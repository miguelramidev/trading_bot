// Qué es nuevo en la corrida de papel (TB-35, docs/design/TB-35-modo-papel.md sección 3): compara el estado recalculado
// (`PaperSnapshot`) con lo ya registrado y devuelve los efectos a aplicar (insertar, avisar), sin duplicar nada. Puro: la hora llega
// como dato (`now`), sin reloj, red ni base. Lo registrado y mandado es la verdad del papel: lo que el recálculo ya no produce se marca
// como divergencia y no se borra.
import type { BacktestTrade, LiveAdvice } from '../backtest/engine.js';
import type { ExitReason } from '../backtest/types.js';
import type { MetricsStrategy } from '../metrics/index.js';
import type { RiskSignalSummary } from '../risk/rules.js';
import type { SignalPlan } from '../signals/index.js';
import type { PaperSnapshot } from './replay.js';

/** Clave natural de una señal dentro de la corrida: par, estrategia y cierre T de la vela de 1h en que se decidió (ms UTC). */
export interface SignalKey {
  symbol: string;
  strategy: MetricsStrategy;
  decidedAt: number;
}

/** Cómo terminó la evaluación de la señal (los `status` de la tabla `signals`). */
export type SignalStatus = 'approved' | 'strategy_rejected' | 'risk_rejected' | 'skipped_gap';

/** Estado de una señal ya registrada, lo justo para no repetir efectos y detectar cambios. */
export interface RecordedSignal extends SignalKey {
  /** Cómo terminó la evaluación cuando se registró. */
  status: SignalStatus;
  /** Lado registrado; `null` sin plan o en el Grid. */
  side: 'long' | 'short' | null;
  /** Cierre recomendado ya avisado (`close_alert_at` no nulo). */
  closeAlerted: boolean;
  /** Ya tiene resultado registrado. */
  hasOutcome: boolean;
}

/** Lo que ya hay registrado de la corrida (cargado al arrancar y mantenido en memoria). */
export interface Recorded {
  signals: readonly RecordedSignal[];
}

/** Parámetros de `reconcile` (salen de `config/paper.ts`). */
export interface ReconcileConfig {
  /** Una señal registrada más tarde que esto después de su cierre T es atrasada (ms). */
  lateAfterMs: number;
}

/** Señal a insertar. */
export interface NewSignal {
  key: SignalKey;
  status: SignalStatus;
  /** Código del rechazo (`dca:stop_too_close`, `risk:max_open_bots`); solo en los rechazos. */
  rejectCode: string | null;
  rejectReason: string | null;
  /** Lado del plan; `null` sin plan o en el Grid (neutral). */
  side: 'long' | 'short' | null;
  /** Régimen confirmado de 4h en T; `null` si el par aún no tenía lectura. */
  regime: LiveAdvice['regime'];
  dailyTrend: LiveAdvice['dailyTrend'];
  /** Cierre de la vela de 1h en T. */
  decisionPrice: number;
  /** Plan y resumen de `risk/`, solo en las aprobadas. */
  plan: SignalPlan | null;
  summary: RiskSignalSummary | null;
  /** Registrada más de `lateAfterMs` después de T. */
  late: boolean;
  /** Hay que mandarla a Telegram: solo las aprobadas (las rechazadas no van, decisión 3 del diseño). */
  notify: boolean;
}

/** Cómo terminó la operación simulada de una señal aprobada. */
export type NewOutcomeResult =
  | { status: 'closed'; trade: BacktestTrade }
  | { status: 'not_opened' };

/** Resultado a insertar (y avisar) de una señal aprobada. */
export interface NewOutcome {
  key: SignalKey;
  result: NewOutcomeResult;
}

/** Aviso "conviene cerrar" de una señal cuya posición simulada sigue abierta. */
export interface CloseAlert {
  key: SignalKey;
  reason: ExitReason;
  /** Cierre T en que se recomendó cerrar. */
  decidedAt: number;
}

/** Todo lo que hay que hacer tras un recálculo; vacío si no hay nada nuevo. */
export interface Effects {
  newSignals: NewSignal[];
  newOutcomes: NewOutcome[];
  closeAlerts: CloseAlert[];
  /** Diferencias entre lo registrado y el recálculo: solo se loguean como `paper_divergence`; no se reemplaza ni se vuelve a anunciar nada. */
  divergences: Divergence[];
}

/** Estado de una señal: cómo terminó la evaluación y el lado del plan. */
export interface SignalState {
  status: SignalStatus;
  side: 'long' | 'short' | null;
}

/** Una señal registrada que el recálculo ya no produce (`current` null) o produce con otro estado o lado. */
export interface Divergence {
  key: SignalKey;
  recorded: SignalState;
  current: SignalState | null;
}

/** Texto único de una clave, para comparar. */
export function signalKeyId(key: SignalKey): string {
  return `${key.symbol}|${key.strategy}|${key.decidedAt}`;
}

function newSignalOf(item: LiveAdvice, now: number, config: ReconcileConfig): NewSignal {
  const key: SignalKey = { symbol: item.symbol, strategy: item.strategy, decidedAt: item.t };
  const base = {
    key,
    regime: item.regime,
    dailyTrend: item.dailyTrend,
    decisionPrice: item.decisionPrice,
    late: now - item.t > config.lateAfterMs,
  };
  const { advice } = item;
  if (advice.kind === 'signal') {
    const { plan } = advice;
    const side = plan.kind === 'grid' ? null : plan.side;
    return { ...base, status: 'approved', rejectCode: null, rejectReason: null, side, plan, summary: advice.summary, notify: true };
  }
  if (advice.kind === 'skipped_gap') {
    return { ...base, status: 'skipped_gap', rejectCode: null, rejectReason: null, side: null, plan: null, summary: null, notify: false };
  }
  return { ...base, status: advice.kind, rejectCode: advice.code, rejectReason: advice.reason, side: null, plan: null, summary: null, notify: false };
}

/**
 * Compara el recálculo con lo registrado y arma los efectos nuevos: señales no registradas, resultados de señales aprobadas que todavía
 * no tienen, avisos de cierre recomendado sin avisar y divergencias. Repetirla con lo que ya se registró no devuelve nada.
 * @param now Hora actual (ms UTC): decide si una señal nueva es atrasada.
 */
export function reconcile(snapshot: PaperSnapshot, recorded: Recorded, now: number, config: ReconcileConfig): Effects {
  const known = new Map(recorded.signals.map((signal) => [signalKeyId(signal), signal]));
  const adviceKey = (item: LiveAdvice): SignalKey => ({ symbol: item.symbol, strategy: item.strategy, decidedAt: item.t });
  const produced = new Map(snapshot.advice.map((item) => [signalKeyId(adviceKey(item)), newSignalOf(item, now, config)]));
  const effects: Effects = {
    newSignals: [...produced.values()].filter((signal) => !known.has(signalKeyId(signal.key))),
    newOutcomes: [],
    closeAlerts: [],
    divergences: [],
  };
  const divergences = new Map<string, Divergence>();
  const diverge = (id: string, previous: RecordedSignal): void => {
    const current = produced.get(id);
    divergences.set(id, {
      key: { symbol: previous.symbol, strategy: previous.strategy, decidedAt: previous.decidedAt },
      recorded: { status: previous.status, side: previous.side },
      current: current === undefined ? null : { status: current.status, side: current.side },
    });
  };
  const fresh = new Set(effects.newSignals.map((signal) => signalKeyId(signal.key)));
  /** Una clave registrada que no es `approved` no recibe resultados ni avisos: si el recálculo los tiene, es una divergencia. */
  const accepts = (key: SignalKey, ok: (item: RecordedSignal) => boolean): boolean => {
    const id = signalKeyId(key);
    if (fresh.has(id)) return true;
    const item = known.get(id);
    if (item === undefined) return false;
    if (item.status !== 'approved') {
      diverge(id, item);
      return false;
    }
    return ok(item);
  };
  for (const trade of snapshot.trades) {
    const key: SignalKey = { symbol: trade.symbol, strategy: trade.strategy, decidedAt: trade.decidedAt ?? trade.openedAt };
    if (accepts(key, (item) => !item.hasOutcome)) effects.newOutcomes.push({ key, result: { status: 'closed', trade } });
  }
  for (const dropped of snapshot.notOpened) {
    const key: SignalKey = { symbol: dropped.symbol, strategy: dropped.strategy, decidedAt: dropped.decidedAt };
    if (accepts(key, (item) => !item.hasOutcome)) effects.newOutcomes.push({ key, result: { status: 'not_opened' } });
  }
  for (const close of snapshot.scheduledCloses) {
    const open = snapshot.open.find((item) => item.symbol === close.symbol);
    if (open === undefined) continue;
    const key: SignalKey = { symbol: open.symbol, strategy: open.strategy, decidedAt: open.decidedAt };
    if (accepts(key, (item) => !item.closeAlerted)) effects.closeAlerts.push({ key, reason: close.reason, decidedAt: close.decidedAt });
  }
  for (const item of recorded.signals) {
    if (item.decidedAt > snapshot.t) continue;
    const id = signalKeyId(item);
    const current = produced.get(id);
    if (current === undefined || current.status !== item.status || current.side !== item.side) diverge(id, item);
  }
  effects.divergences = [...divergences.values()];
  return effects;
}
