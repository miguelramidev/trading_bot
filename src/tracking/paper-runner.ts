// Orquestador del modo papel (TB-35, docs/design/TB-35-modo-papel.md sección 4), todavía sin base ni Telegram: en cada cierre completo de
// 1h recalcula la corrida (`replayRun`), compara con lo que lleva en memoria (`reconcile`) y registra en el log lo nuevo. Una sola
// evaluación por cierre; el reloj y la red viven acá y en `market/live-data.ts`, `replay` y `reconcile` siguen puros.
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import type { PaperConfig } from '../config/paper.js';
import { defaultRegimeConfig } from '../config/regime.js';
import { defaultRiskConfig } from '../config/risk.js';
import { enabledStrategies } from '../config/strategies.js';
import { defaultTrendConfig } from '../config/trend.js';
import { costsOf } from '../backtest/study.js';
import { INTERVAL_MS, type ExchangeLogger } from '../exchange/types.js';
import type { LiveMarketData } from '../market/live-data.js';
import { reconcile, signalKeyId, type Effects, type RecordedSignal } from './reconcile.js';
import { replayRun, type PaperRun } from './replay.js';

/** Dependencias de `createPaperRunner`. */
export interface PaperRunnerDeps {
  run: PaperRun;
  data: Pick<LiveMarketData, 'onCloseReady' | 'rawAt'>;
  config: Pick<PaperConfig, 'lateAfterMs' | 'replayWarnMs'>;
  logger: ExchangeLogger;
  /** Hora actual (ms UTC). */
  clock: { now(): number };
  /** Lo ya registrado de la corrida (con la base, lo carga el arranque; en memoria, vacío). */
  recorded?: readonly RecordedSignal[];
}

/** El orquestador en marcha. */
export interface PaperRunner {
  /** Lo que el runner lleva registrado hasta ahora (para retomar la corrida en otro runner). */
  recorded(): RecordedSignal[];
}

/** La próxima hora en punto (UTC) después de `now`: el inicio de una corrida nueva. */
export function nextFullHour(now: number): number {
  return (Math.floor(now / INTERVAL_MS['1h']) + 1) * INTERVAL_MS['1h'];
}

/** La corrida con la configuración por defecto: estrategias habilitadas, capital fijo y costos del backtest. */
export function buildPaperRun(startedAt: number, symbols: readonly string[]): PaperRun {
  const configs = { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig };
  return {
    startedAt,
    symbols,
    strategies: enabledStrategies(),
    configs,
    costs: costsOf(configs),
    account: { fixedCapital: defaultBacktestConfig.fixedCapital, ladderStages: defaultBacktestConfig.ladderStages },
    regimeConfig: defaultRegimeConfig,
    trendConfig: defaultTrendConfig,
  };
}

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

/** Arma el runner y lo engancha a los cierres completos de `data`. */
export function createPaperRunner(deps: PaperRunnerDeps): PaperRunner {
  const { run, data, config, logger, clock } = deps;
  const recorded = new Map((deps.recorded ?? []).map((signal) => [signalKeyId(signal), signal]));
  /** Divergencias ya logueadas: el recálculo las repite en cada cierre mientras lo registrado no cambie. */
  const loggedDivergences = new Set<string>();
  const iso = (ms: number): string => new Date(ms).toISOString();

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

  function evaluate(t: number): void {
    if (t <= run.startedAt) return;
    const started = performance.now();
    try {
      const snapshot = replayRun(data.rawAt(t), run, t);
      const replayMs = Math.round(performance.now() - started);
      const effects = reconcile(snapshot, { signals: [...recorded.values()] }, clock.now(), config);
      applyEffects(recorded, effects);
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
      logger.error({ t: iso(t), error: error instanceof Error ? error.message : String(error) }, 'paper_replay_failed');
    }
  }

  data.onCloseReady((t) => evaluate(t));
  return { recorded: () => [...recorded.values()] };
}
