// Orquestador del modo papel (TB-35, docs/design/TB-35-modo-papel.md sección 4), todavía sin base ni Telegram: en cada cierre completo de
// 1h recalcula la corrida (`replayRun`), compara con lo que lleva en memoria (`reconcile`) y registra en el log lo nuevo. Una sola
// evaluación por cierre; el reloj y la red viven acá y en `market/live-data.ts`, `replay` y `reconcile` siguen puros.
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultBreakoutConfig } from '../config/breakout.js';
import { defaultMarketConfig } from '../config/market.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import type { PaperConfig } from '../config/paper.js';
import { defaultRegimeConfig } from '../config/regime.js';
import { defaultRiskConfig } from '../config/risk.js';
import { enabledStrategies } from '../config/strategies.js';
import { defaultTrendConfig } from '../config/trend.js';
import { costsOf } from '../backtest/study.js';
import type { ExitReason } from '../backtest/types.js';
import { INTERVAL_MS, type ExchangeLogger } from '../exchange/types.js';
import type { LiveMarketData } from '../market/live-data.js';
import {
  reconcile,
  signalKeyId,
  type Effects,
  type NewOutcome,
  type NewSignal,
  type RecordedSignal,
  type SignalKey,
  type SignalStatus,
} from './reconcile.js';
import type { MetricsStrategy } from '../metrics/index.js';
import { replayRun, type PaperRun } from './replay.js';
import {
  RunClosedError,
  type AppliedEffects,
  type CloseEffects,
  type LeaseRequest,
  type NewOutcome as StoreNewOutcome,
  type OutcomeRow,
  type RecordedRun,
  type SignalKey as StoreSignalKey,
  type SignalRow,
  type Store,
} from './store.js';

/** Señal tal como la ve quien notifica: de la base (con `id`) o recién calculada y todavía sin registrar (`id: null`). */
export type SignalNotice = Pick<
  SignalRow,
  'symbol' | 'strategy' | 'decidedAt' | 'side' | 'regime' | 'dailyTrend' | 'decisionPrice' | 'plan' | 'summary' | 'late'
> & { id: number | null; telegramMessageId: number | null };

/** Resultado de una señal tal como lo ve quien notifica. */
export type OutcomeNotice = Omit<OutcomeRow, 'signalId' | 'createdAt' | 'notifiedAt' | 'notifyError'>;

/** Lo que hay que avisar. Una señal con `id: null` no quedó registrada (la base falló): el mensaje lo dice. */
export type NotifyEvent =
  | { kind: 'signal'; signal: SignalNotice }
  | { kind: 'close_alert'; signal: SignalNotice; reason: ExitReason | null; closeDecidedAt: Date }
  | { kind: 'outcome'; signal: SignalNotice; outcome: OutcomeNotice };

/** Envía un aviso (Telegram, en TB-13). Devuelve el id del mensaje, o `null` si no hay (solo log). Tira error si no se pudo enviar. */
export type Notify = (event: NotifyEvent) => Promise<{ messageId: number | null }>;

/** Lo que el runner necesita de `Store`. */
export type PaperStore = Pick<
  Store,
  | 'renewLease'
  | 'releaseLease'
  | 'loadRecorded'
  | 'recordCloseEffects'
  | 'markNotified'
  | 'markNotifyError'
  | 'markCloseAlertSent'
  | 'markOutcomeNotified'
  | 'markOutcomeNotifyError'
  | 'listPendingNotifications'
  | 'listPendingCloseAlerts'
  | 'listPendingOutcomes'
>;

/** Registro en la base: con esto el runner escribe y notifica; sin esto sigue en memoria y solo loguea. */
export interface PaperRegistry {
  store: PaperStore;
  notify: Notify;
  runId: number;
  /** El turno que tomó `startPaperRun`: se renueva en cada cierre. */
  lease: LeaseRequest;
  /** Lo ya registrado de la corrida (de `startPaperRun`). */
  recorded: RecordedRun;
  /** Se llama una vez cuando otra máquina tomó el turno: el runner ya dejó de escribir y de notificar; el caller detiene el resto. */
  onLeaseLost?: () => void;
}

/** Dependencias de `createPaperRunner`. */
export interface PaperRunnerDeps {
  run: PaperRun;
  data: Pick<LiveMarketData, 'onCloseReady' | 'rawAt'>;
  config: Pick<PaperConfig, 'lateAfterMs' | 'replayWarnMs'>;
  logger: ExchangeLogger;
  /** Hora actual (ms UTC). */
  clock: { now(): number };
  /** Lo ya registrado de la corrida, en memoria (sin `registry`; con `registry` sale de `registry.recorded`). */
  recorded?: readonly RecordedSignal[];
  registry?: PaperRegistry;
}

/** El orquestador en marcha. */
export interface PaperRunner {
  /** Lo que el runner lleva registrado hasta ahora (para retomar la corrida en otro runner). */
  recorded(): RecordedSignal[];
  /** Se resuelve cuando terminó lo que tenía en cola (cierres y reenvío de pendientes). */
  idle(): Promise<void>;
  /** Deja de procesar cierres y libera el turno (si todavía es nuestro). Para el cierre limpio (Ctrl+C). */
  release(): Promise<void>;
}

/** La próxima hora en punto (UTC) después de `now`: el inicio de una corrida nueva. */
export function nextFullHour(now: number): number {
  return (Math.floor(now / INTERVAL_MS['1h']) + 1) * INTERVAL_MS['1h'];
}

/** La corrida con la configuración por defecto: estrategias habilitadas, capital fijo y costos del backtest. */
export function buildPaperRun(startedAt: number, symbols: readonly string[]): PaperRun {
  const strategies = enabledStrategies();
  const configs = {
    grid: defaultGridConfig,
    dca: defaultDcaConfig,
    risk: defaultRiskConfig,
    // Habilitado, el breakout también decide: entra en la foto de la configuración (si cambia, la corrida no se retoma).
    ...(strategies.includes('breakout') ? { breakout: defaultBreakoutConfig } : {}),
  };
  return {
    startedAt,
    symbols,
    strategies,
    historyCandles: defaultMarketConfig.historyCandles,
    configs,
    costs: costsOf(configs),
    account: { fixedCapital: defaultBacktestConfig.fixedCapital, ladderStages: defaultBacktestConfig.ladderStages },
    regimeConfig: defaultRegimeConfig,
    trendConfig: defaultTrendConfig,
  };
}

const EXIT_REASONS: readonly ExitReason[] = [
  'take_profit', 'stop', 'liquidation', 'close_signal', 'stop_bottom', 'stop_top', 'out_of_range', 'adx_trend', 'end_of_data',
];

function exitReasonOf(value: string): ExitReason {
  const found = EXIT_REASONS.find((reason) => reason === value);
  if (found === undefined) throw new Error(`Motivo de cierre desconocido: ${value}`);
  return found;
}

const storeKey = (key: SignalKey): StoreSignalKey => ({ symbol: key.symbol, strategy: key.strategy, decidedAt: new Date(key.decidedAt) });
const rowKeyId = (row: Pick<SignalRow, 'symbol' | 'strategy' | 'decidedAt'>): string => `${row.symbol}|${row.strategy}|${row.decidedAt.getTime()}`;

function storeOutcomeOf({ key, result }: NewOutcome): StoreNewOutcome {
  if (result.status === 'not_opened') return { signal: storeKey(key), source: 'simulated', status: 'not_opened' };
  const { trade } = result;
  if (trade.entryPrice === undefined) throw new Error(`La operación ${trade.id} no trae precio de entrada simulado`);
  return {
    signal: storeKey(key),
    source: 'simulated',
    status: 'closed',
    openedAt: new Date(trade.openedAt),
    entryPrice: trade.entryPrice,
    closedAt: new Date(trade.closedAt),
    exitReason: exitReasonOf(trade.exitReason),
    exitPrice: trade.exitPrice,
    capitalAtOpen: trade.capitalAtOpen,
    riskUsdt: trade.riskUsdt,
    grossPnlUsdt: trade.grossPnlUsdt,
    feesUsdt: trade.feesUsdt,
    fundingUsdt: trade.fundingUsdt,
    netPnlUsdt: trade.netPnlUsdt,
    filledOrders: trade.filledOrders,
    totalOrders: trade.totalOrders,
  };
}

/** Los efectos de `reconcile` (ms) como filas para `store` (Date). */
export function toCloseEffects(effects: Effects, now: number): CloseEffects {
  return {
    signals: effects.newSignals.map((s) => ({
      symbol: s.key.symbol,
      strategy: s.key.strategy,
      decidedAt: new Date(s.key.decidedAt),
      status: s.status,
      rejectCode: s.rejectCode,
      rejectReason: s.rejectReason,
      side: s.side,
      regime: s.regime,
      dailyTrend: s.dailyTrend,
      decisionPrice: s.decisionPrice,
      plan: s.plan,
      summary: s.summary,
      maxLossUsdt: s.summary?.maxLossUsdt ?? null,
      late: s.late,
    })),
    outcomes: effects.newOutcomes.map(storeOutcomeOf),
    closeAlerts: effects.closeAlerts.map(({ key }) => ({ signal: storeKey(key), at: new Date(now) })),
  };
}

function outcomeNoticeOf(outcome: StoreNewOutcome): OutcomeNotice {
  if (outcome.status === 'not_opened') {
    return {
      status: 'not_opened', source: outcome.source, openedAt: null, entryPrice: null, closedAt: null, exitReason: null, exitPrice: null,
      filledOrders: null, totalOrders: null, capitalAtOpen: null, riskUsdt: null, grossPnlUsdt: null, feesUsdt: null, fundingUsdt: null,
      netPnlUsdt: null,
    };
  }
  return { ...outcome, filledOrders: outcome.filledOrders ?? null, totalOrders: outcome.totalOrders ?? null };
}

function noticeOfNew(s: NewSignal): SignalNotice {
  return {
    id: null,
    telegramMessageId: null,
    symbol: s.key.symbol,
    strategy: s.key.strategy,
    decidedAt: new Date(s.key.decidedAt),
    side: s.side,
    regime: s.regime,
    dailyTrend: s.dailyTrend,
    decisionPrice: s.decisionPrice,
    plan: s.plan,
    summary: s.summary,
    late: s.late,
  };
}

/** Estado de lo ya registrado, en el formato de `reconcile`. */
export function recordedSignalsOf(recorded: RecordedRun): RecordedSignal[] {
  const withOutcome = new Set(recorded.outcomes.map((o) => o.signalId));
  return recorded.signals.flatMap((row): RecordedSignal[] => {
    const status = SIGNAL_STATUSES.find((value) => value === row.status);
    const strategy = METRICS_STRATEGIES.find((value) => value === row.strategy);
    if (status === undefined || strategy === undefined) return [];
    return [{
      symbol: row.symbol,
      strategy,
      decidedAt: row.decidedAt.getTime(),
      status,
      side: row.side === 'long' || row.side === 'short' ? row.side : null,
      closeAlerted: row.closeAlertAt !== null,
      hasOutcome: withOutcome.has(row.id),
    }];
  });
}

const SIGNAL_STATUSES: readonly SignalStatus[] = ['approved', 'strategy_rejected', 'risk_rejected', 'skipped_gap'];
const METRICS_STRATEGIES: readonly MetricsStrategy[] = ['grid', 'dca', 'breakout'];

/** Anota en memoria lo que `effects` registró (el equivalente de insertar en la base). */
function applyEffects(recorded: Map<string, RecordedSignal>, effects: Effects): void {
  for (const { key, status, side } of effects.newSignals) {
    recorded.set(signalKeyId(key), { ...key, status, side, closeAlerted: false, hasOutcome: false });
  }
  for (const { key } of effects.newOutcomes) {
    const item = recorded.get(signalKeyId(key));
    if (item !== undefined) recorded.set(signalKeyId(key), { ...item, hasOutcome: true });
  }
  for (const { key } of effects.closeAlerts) {
    const item = recorded.get(signalKeyId(key));
    if (item !== undefined) recorded.set(signalKeyId(key), { ...item, closeAlerted: true });
  }
}

/** Un aviso para mandar: `signalId` null si la señal no está en la base (no hay marca que escribir). */
interface Outgoing {
  tag: 's' | 'o' | 'c';
  keyId: string;
  signalId: number | null;
  event: NotifyEvent;
}

/** Aviso ya mandado sin que la base lo supiera: se marca cuando la base vuelve. */
interface Delivered {
  messageId: number | null;
  at: Date;
  /** Id de la fila, si ya se conoce (la marca falló con la fila existente); sin él, se busca por clave cuando la base vuelve. */
  signalId?: number;
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Arma el runner y lo engancha a los cierres completos de `data`. Con `registry` escribe en la base y notifica; sin él, solo loguea. */
export function createPaperRunner(deps: PaperRunnerDeps): PaperRunner {
  const { run, data, config, logger, clock, registry } = deps;
  const initial = registry === undefined ? (deps.recorded ?? []) : recordedSignalsOf(registry.recorded);
  const recorded = new Map(initial.map((signal) => [signalKeyId(signal), signal]));
  /** Filas de la base por clave y por id: dan el `id` y el mensaje de Telegram de lo ya registrado. */
  const rowsByKey = new Map<string, SignalRow>();
  const rowsById = new Map<number, SignalRow>();
  const delivered = new Map<string, Delivered>();
  /** Divergencias ya logueadas: el recálculo las repite en cada cierre mientras lo registrado no cambie. */
  const loggedDivergences = new Set<string>();
  const iso = (ms: number): string => new Date(ms).toISOString();
  let stopped = false;
  /** Hay avisos que fallaron: se reintentan en el cierre siguiente con `listPending*` (sin consultar la base si no hay ninguno). */
  let hasPending = false;
  let chain: Promise<void> = Promise.resolve();

  const remember = (row: SignalRow): void => {
    rowsByKey.set(rowKeyId(row), row);
    rowsById.set(row.id, row);
  };
  if (registry !== undefined) registry.recorded.signals.forEach(remember);

  function logEffects(t: number, effects: Effects): void {
    for (const { key, status, rejectCode, side, decisionPrice, late, notify } of effects.newSignals) {
      logger.info(
        { symbol: key.symbol, strategy: key.strategy, decidedAt: iso(key.decidedAt), status, rejectCode, side, decisionPrice, late, notify },
        'paper_signal',
      );
    }
    for (const { key, result } of effects.newOutcomes) {
      const detail = result.status === 'closed' ? { exitReason: result.trade.exitReason, netPnlUsdt: result.trade.netPnlUsdt } : {};
      logger.info({ symbol: key.symbol, strategy: key.strategy, decidedAt: iso(key.decidedAt), outcome: result.status, ...detail }, 'paper_outcome');
    }
    for (const { key, reason, decidedAt } of effects.closeAlerts) {
      logger.info({ symbol: key.symbol, strategy: key.strategy, openedAt: iso(key.decidedAt), reason, closeDecidedAt: iso(decidedAt) }, 'paper_close_alert');
    }
    for (const { key, recorded: before, current } of effects.divergences) {
      const id = `${signalKeyId(key)}|${before.status}|${before.side}|${current?.status}|${current?.side}`;
      if (loggedDivergences.has(id)) continue;
      loggedDivergences.add(id);
      logger.warn({ symbol: key.symbol, strategy: key.strategy, decidedAt: iso(key.decidedAt), t: iso(t), recorded: before, current }, 'paper_divergence');
    }
  }

  /** Manda los avisos y anota cada envío. Si `notify` falla: `markNotifyError` y queda para el cierre siguiente. */
  async function deliver(items: Outgoing[]): Promise<void> {
    if (registry === undefined) return;
    const { store, notify } = registry;
    for (const item of items) {
      let messageId: number | null;
      try {
        ({ messageId } = await notify(item.event));
      } catch (error) {
        hasPending = true;
        logger.warn({ kind: item.event.kind, key: item.keyId, error: errorText(error) }, 'paper_notify_failed');
        await markFailed(store, item, errorText(error));
        continue;
      }
      const at = new Date(clock.now());
      if (item.signalId === null) {
        delivered.set(`${item.tag}|${item.keyId}`, { messageId, at });
        continue;
      }
      await markSent(store, item.tag, item.keyId, item.signalId, { messageId, at });
    }
  }

  async function markFailed(store: PaperStore, item: Outgoing, error: string): Promise<void> {
    if (item.signalId === null || item.tag === 'c') return;
    try {
      if (item.tag === 's') await store.markNotifyError(item.signalId, error);
      else await store.markOutcomeNotifyError(item.signalId, error);
    } catch (markError) {
      logger.warn({ key: item.keyId, error: errorText(markError) }, 'paper_mark_failed');
    }
  }

  /** Anota el envío en la base. Si falla, el aviso ya salió: queda en `delivered` (con su fila) y se reintenta la marca en el cierre siguiente, sin renotificar. */
  async function markSent(store: PaperStore, tag: Outgoing['tag'], keyId: string, signalId: number, sent: Delivered): Promise<boolean> {
    try {
      if (tag === 's') {
        await store.markNotified(signalId, { at: sent.at, telegramMessageId: sent.messageId });
        const row = rowsById.get(signalId);
        if (row !== undefined) remember({ ...row, notifiedAt: sent.at, telegramMessageId: sent.messageId });
      } else if (tag === 'o') await store.markOutcomeNotified(signalId, sent.at);
      else await store.markCloseAlertSent(signalId, sent.at);
      return true;
    } catch (error) {
      logger.warn({ tag, signalId, error: errorText(error) }, 'paper_mark_failed');
      delivered.set(`${tag}|${keyId}`, { messageId: sent.messageId, at: sent.at, signalId });
      return false;
    }
  }

  /** Marca lo que ya se mandó y la base todavía no sabe: lo enviado sin registro (se busca su fila) y las marcas que fallaron (ya tienen fila). */
  async function flushDelivered(store: PaperStore): Promise<void> {
    if (registry === undefined || delivered.size === 0) return;
    if ([...delivered.values()].some((sent) => sent.signalId === undefined)) {
      (await store.loadRecorded(registry.runId)).signals.forEach(remember);
    }
    for (const [id, sent] of [...delivered]) {
      const separator = id.indexOf('|');
      const keyId = id.slice(separator + 1);
      const signalId = sent.signalId ?? rowsByKey.get(keyId)?.id;
      if (signalId === undefined) continue;
      if (await markSent(store, id.slice(0, separator) as Outgoing['tag'], keyId, signalId, sent)) delivered.delete(id);
    }
  }

  /**
   * Reenvía lo que quedó sin mandar (al tomar el turno, y en cada cierre si algún envío falló). Lo ya entregado cuya marca falló
   * (`delivered`) se salta: sale en `listPending*` pero no se renotifica.
   * Límite conocido (M2): si otra máquina toma el turno con `--take-over` justo a mitad de un cierre, la anterior puede haber enviado un
   * aviso sin marcarlo todavía, y esta lo reenvía: un aviso doble es inherente a tomar el turno a la fuerza y no se corrige.
   */
  async function resendPending(): Promise<void> {
    if (registry === undefined) return;
    const { store, runId } = registry;
    hasPending = false;
    try {
      const signals = await store.listPendingNotifications(runId);
      const alerts = await store.listPendingCloseAlerts(runId);
      const outcomes = await store.listPendingOutcomes(runId);
      signals.forEach(remember);
      const items = ([
        // Salió tarde: va marcada como atrasada.
        ...signals.map((row): Outgoing => ({ tag: 's', keyId: rowKeyId(row), signalId: row.id, event: { kind: 'signal', signal: { ...row, late: true } } })),
        ...alerts.map((row): Outgoing => ({
          tag: 'c',
          keyId: rowKeyId(row),
          signalId: row.id,
          event: { kind: 'close_alert', signal: row, reason: null, closeDecidedAt: row.closeAlertAt ?? new Date(clock.now()) },
        })),
        ...outcomes.map(({ outcome, signal }): Outgoing => ({
          tag: 'o',
          keyId: rowKeyId(signal),
          signalId: signal.id,
          event: { kind: 'outcome', signal, outcome },
        })),
      ] satisfies Outgoing[]).filter((item) => !delivered.has(`${item.tag}|${item.keyId}`));
      if (items.length > 0) logger.info({ signals: signals.length, closeAlerts: alerts.length, outcomes: outcomes.length }, 'paper_resend_pending');
      await deliver(items);
    } catch (error) {
      hasPending = true;
      logger.warn({ error: errorText(error) }, 'paper_resend_failed');
    }
  }

  /** Avisos de un cierre cuyos efectos se registraron: solo lo que de verdad se insertó. */
  function outgoingRegistered(effects: Effects, applied: AppliedEffects): Outgoing[] {
    const items: Outgoing[] = [];
    for (const row of applied.signals) {
      remember(row);
      const keyId = rowKeyId(row);
      const fresh = effects.newSignals.find((s) => signalKeyId(s.key) === keyId);
      if (row.status === 'approved' && !delivered.has(`s|${keyId}`)) {
        items.push({ tag: 's', keyId, signalId: row.id, event: { kind: 'signal', signal: { ...row, late: fresh?.late ?? row.late } } });
      }
    }
    for (const outcome of applied.outcomes) {
      const signal = rowsById.get(outcome.signalId);
      if (signal === undefined || delivered.has(`o|${rowKeyId(signal)}`)) continue;
      items.push({ tag: 'o', keyId: rowKeyId(signal), signalId: signal.id, event: { kind: 'outcome', signal, outcome } });
    }
    for (const row of applied.closeAlerts) {
      remember(row);
      const keyId = rowKeyId(row);
      const alert = effects.closeAlerts.find((c) => signalKeyId(c.key) === keyId);
      if (delivered.has(`c|${keyId}`)) continue;
      items.push({
        tag: 'c',
        keyId,
        signalId: row.id,
        event: { kind: 'close_alert', signal: row, reason: alert?.reason ?? null, closeDecidedAt: new Date(alert?.decidedAt ?? clock.now()) },
      });
    }
    return items;
  }

  /** Avisos de un cierre que no se pudo registrar: salen igual, sin `id` (el mensaje dice "No quedó registrada"). */
  function outgoingUnregistered(effects: Effects): Outgoing[] {
    const items: Outgoing[] = [];
    const noticeOf = (key: SignalKey): SignalNotice | undefined => {
      const fresh = effects.newSignals.find((s) => signalKeyId(s.key) === signalKeyId(key));
      if (fresh !== undefined) return noticeOfNew(fresh);
      return rowsByKey.get(signalKeyId(key));
    };
    for (const s of effects.newSignals) {
      const keyId = signalKeyId(s.key);
      if (s.notify && !delivered.has(`s|${keyId}`)) items.push({ tag: 's', keyId, signalId: null, event: { kind: 'signal', signal: noticeOfNew(s) } });
    }
    for (const outcome of effects.newOutcomes) {
      const keyId = signalKeyId(outcome.key);
      const signal = noticeOf(outcome.key);
      if (signal === undefined || delivered.has(`o|${keyId}`)) continue;
      const notice = outcomeNoticeOf(storeOutcomeOf(outcome));
      items.push({ tag: 'o', keyId, signalId: null, event: { kind: 'outcome', signal, outcome: notice } });
    }
    for (const alert of effects.closeAlerts) {
      const keyId = signalKeyId(alert.key);
      const signal = noticeOf(alert.key);
      if (signal === undefined || delivered.has(`c|${keyId}`)) continue;
      items.push({ tag: 'c', keyId, signalId: null, event: { kind: 'close_alert', signal, reason: alert.reason, closeDecidedAt: new Date(alert.decidedAt) } });
    }
    return items;
  }

  /** Renueva el turno. `lost`: otra máquina lo tomó. `unknown`: no se pudo preguntar (base caída): se sigue, como pide TB-24. */
  async function renew(): Promise<'ok' | 'lost' | 'unknown'> {
    if (registry === undefined) return 'ok';
    try {
      return (await registry.store.renewLease(registry.runId, registry.lease)) ? 'ok' : 'lost';
    } catch (error) {
      logger.warn({ error: errorText(error) }, 'paper_lease_renew_failed');
      return 'unknown';
    }
  }

  /** Otra máquina tiene el turno o la corrida se cerró: el runner deja de escribir y de notificar y avisa al caller. */
  function loseLease(reg: PaperRegistry, t: number): void {
    stopped = true;
    logger.error({ runId: reg.runId, t: iso(t) }, 'lease_lost');
    reg.onLeaseLost?.();
  }

  async function handleClose(t: number): Promise<void> {
    if (stopped || t <= run.startedAt) return;
    const started = performance.now();
    try {
      const snapshot = replayRun(data.rawAt(t), run, t);
      const replayMs = Math.round(performance.now() - started);
      const effects = reconcile(snapshot, { signals: [...recorded.values()] }, clock.now(), config);
      if (registry !== undefined) {
        if ((await renew()) === 'lost') {
          loseLease(registry, t);
          return;
        }
        if (hasPending) await resendPending();
        if (!(await register(registry, effects))) {
          loseLease(registry, t);
          return;
        }
      } else {
        applyEffects(recorded, effects);
      }
      logEffects(t, effects);
      const context = {
        t: iso(t),
        replayMs,
        latencyMs: clock.now() - t,
        newSignals: effects.newSignals.length,
        newOutcomes: effects.newOutcomes.length,
        closeAlerts: effects.closeAlerts.length,
        divergences: effects.divergences.length,
      };
      if (replayMs > config.replayWarnMs) logger.warn({ ...context, replayWarnMs: config.replayWarnMs }, 'paper_replay_slow');
      logger.info(context, 'paper_replay');
    } catch (error) {
      logger.error({ t: iso(t), error: errorText(error) }, 'paper_replay_failed');
    }
  }

  /** Guarda los efectos y notifica. Devuelve `false` si la corrida ya se cerró (no escribió ni avisó nada). Si la base falla, notifica igual sin registro y no da nada por guardado (se reintenta en el cierre siguiente). */
  async function register(reg: PaperRegistry, effects: Effects): Promise<boolean> {
    const now = clock.now();
    let applied: AppliedEffects | null = null;
    try {
      applied = await reg.store.recordCloseEffects(reg.runId, toCloseEffects(effects, now));
    } catch (error) {
      if (error instanceof RunClosedError) return false;
      logger.error({ runId: reg.runId, error: errorText(error) }, 'paper_record_failed');
    }
    if (applied === null) {
      await deliver(outgoingUnregistered(effects));
      return true;
    }
    applyEffects(recorded, effects);
    // Lo saliente se calcula antes de `flushDelivered`: lo ya entregado sin registro nunca se renotifica.
    const outgoing = outgoingRegistered(effects, applied);
    try {
      await flushDelivered(reg.store);
    } catch (error) {
      logger.warn({ error: errorText(error) }, 'paper_flush_failed');
    }
    await deliver(outgoing);
    return true;
  }

  const enqueue = (job: () => Promise<void>): void => {
    chain = chain.then(job);
  };
  data.onCloseReady((t) => enqueue(() => handleClose(t)));
  // Al tomar el turno se reenvía lo que dejó pendiente la máquina anterior.
  if (registry !== undefined) enqueue(resendPending);

  return {
    recorded: () => [...recorded.values()],
    idle: () => chain,
    release: async () => {
      const wasLost = stopped;
      stopped = true;
      await chain;
      if (registry === undefined || wasLost) return;
      try {
        // Antes de devolver el turno, se intenta marcar lo enviado cuya marca falló (si no, la próxima máquina lo renotificaría).
        await flushDelivered(registry.store).catch((error: unknown) => logger.warn({ error: errorText(error) }, 'paper_flush_failed'));
        await registry.store.releaseLease(registry.runId, registry.lease.holder);
      } catch (error) {
        logger.warn({ error: errorText(error) }, 'paper_lease_release_failed');
      }
    },
  };
}
