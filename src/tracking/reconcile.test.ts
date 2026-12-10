// Prueba `reconcile` (TB-35): detecta señales, resultados y avisos de cierre nuevos contra lo ya registrado, sin duplicar, marca las
// atrasadas y las divergencias, y es idempotente (aplicar sus efectos y repetirlo no devuelve nada).
import { describe, expect, it } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import { defaultTrendConfig } from '../config/trend.js';
import { HOUR_MS, T0, cycleBars, fastRegimeConfig, rawFrom1h, waveAfter, type Cycle } from '../../tests/helpers/backtest-scenarios.js';
import { reconcile, signalKeyId, type Effects, type Recorded, type RecordedSignal } from './reconcile.js';
import { replayRun, type PaperRun } from './replay.js';

const SYMBOL = 'SOLUSDT';
const DAY_MS = 24 * HOUR_MS;
const CONFIG = { lateAfterMs: 120_000 };
const FIRST: Cycle = { trend: 289, pullback: 6, after: 'tp' };
const SIGNAL_T = T0 + 296 * HOUR_MS;

const run: PaperRun = {
  startedAt: T0,
  symbols: [SYMBOL],
  strategies: ['dca'],
  configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig },
  costs: { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 },
  account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
  regimeConfig: fastRegimeConfig,
  trendConfig: defaultTrendConfig,
};

function snapshotOf(cycles: readonly Cycle[], T: number, extraWave = 0) {
  const base = cycleBars(cycles);
  const bars = extraWave > 0 ? waveAfter(base, extraWave) : base;
  const full = rawFrom1h(SYMBOL, bars);
  const raw = {
    [SYMBOL]: {
      ...full,
      candles1h: full.candles1h.filter((c) => c.openTime + HOUR_MS <= T),
      candles4h: full.candles4h.filter((c) => c.openTime + 4 * HOUR_MS <= T),
      candles1d: full.candles1d.filter((c) => c.openTime + DAY_MS <= T),
    },
  };
  return replayRun(raw, run, T);
}

/** Lo que quedaría registrado después de aplicar los efectos. */
function applied(before: Recorded, effects: Effects): Recorded {
  const map = new Map<string, RecordedSignal>(before.signals.map((s) => [signalKeyId(s), s]));
  for (const signal of effects.newSignals) map.set(signalKeyId(signal.key), { ...signal.key, status: signal.status, side: signal.side, closeAlerted: false, hasOutcome: false });
  for (const outcome of effects.newOutcomes) {
    const found = map.get(signalKeyId(outcome.key));
    if (found !== undefined) map.set(signalKeyId(outcome.key), { ...found, hasOutcome: true });
  }
  for (const alert of effects.closeAlerts) {
    const found = map.get(signalKeyId(alert.key));
    if (found !== undefined) map.set(signalKeyId(alert.key), { ...found, closeAlerted: true });
  }
  return { signals: [...map.values()] };
}

const EMPTY: Recorded = { signals: [] };

describe('señales nuevas', () => {
  const snapshot = snapshotOf([FIRST], SIGNAL_T);

  it('una señal aprobada no registrada se inserta con su plan y se manda', () => {
    const effects = reconcile(snapshot, EMPTY, SIGNAL_T + 1000, CONFIG);
    expect(effects.newSignals).toHaveLength(1);
    const [signal] = effects.newSignals;
    expect(signal?.key).toEqual({ symbol: SYMBOL, strategy: 'dca', decidedAt: SIGNAL_T });
    expect(signal?.status).toBe('approved');
    expect(signal?.notify).toBe(true);
    expect(signal?.late).toBe(false);
    expect(signal?.side).toBe('long');
    expect(signal?.plan?.kind).toBe('dca');
    expect(signal?.summary?.maxLossUsdt).toBeGreaterThan(0);
    expect(signal?.decisionPrice).toBeGreaterThan(0);
  });

  it('una señal registrada hace más de lateAfterMs se marca atrasada', () => {
    const effects = reconcile(snapshot, EMPTY, SIGNAL_T + CONFIG.lateAfterMs + 1, CONFIG);
    expect(effects.newSignals[0]?.late).toBe(true);
    const onTime = reconcile(snapshot, EMPTY, SIGNAL_T + CONFIG.lateAfterMs, CONFIG);
    expect(onTime.newSignals[0]?.late).toBe(false);
  });

  it('lo ya registrado no se vuelve a insertar ni a mandar', () => {
    const recorded: Recorded = { signals: [{ symbol: SYMBOL, strategy: 'dca', decidedAt: SIGNAL_T, status: 'approved', side: 'long', closeAlerted: false, hasOutcome: false }] };
    const effects = reconcile(snapshot, recorded, SIGNAL_T + 1000, CONFIG);
    expect(effects.newSignals).toEqual([]);
  });

  it('las rechazadas se insertan con su código y motivo, pero no se mandan', () => {
    const rejectedAt = SIGNAL_T - HOUR_MS;
    const rejected = {
      t: rejectedAt,
      symbol: SYMBOL,
      strategy: 'dca' as const,
      advice: { kind: 'risk_rejected' as const, code: 'risk:max_open_bots' as const, reason: 'Ya hay un bot abierto.' },
      regime: 'tendencia_alcista' as const,
      dailyTrend: 'alcista' as const,
      decisionPrice: 101.5,
    };
    const effects = reconcile({ ...snapshot, advice: [rejected, ...snapshot.advice] }, EMPTY, SIGNAL_T, CONFIG);
    const found = effects.newSignals.find((s) => s.key.decidedAt === rejectedAt);
    expect(found).toMatchObject({ status: 'risk_rejected', rejectCode: 'risk:max_open_bots', rejectReason: 'Ya hay un bot abierto.', notify: false, plan: null, summary: null, decisionPrice: 101.5 });
    expect(effects.newSignals.filter((s) => s.notify)).toHaveLength(1);
  });

  it('un hueco de velas saltado se registra sin mandarse', () => {
    const gap = { t: SIGNAL_T - HOUR_MS, symbol: SYMBOL, strategy: 'dca' as const, advice: { kind: 'skipped_gap' as const }, regime: null, dailyTrend: 'sin_datos' as const, decisionPrice: 100 };
    const effects = reconcile({ ...snapshot, advice: [gap] }, EMPTY, SIGNAL_T, CONFIG);
    expect(effects.newSignals[0]).toMatchObject({ status: 'skipped_gap', notify: false, rejectCode: null });
  });
});

describe('resultados', () => {
  it('una operación cerrada de una señal registrada sin resultado se inserta una vez', () => {
    const T = SIGNAL_T + 2 * HOUR_MS; // la vela del pico cierra el take profit a las 298 h
    const snapshot = snapshotOf([FIRST], T);
    expect(snapshot.trades).toHaveLength(1);
    const recorded: Recorded = { signals: [{ symbol: SYMBOL, strategy: 'dca', decidedAt: SIGNAL_T, status: 'approved', side: 'long', closeAlerted: false, hasOutcome: false }] };
    const effects = reconcile(snapshot, recorded, T, CONFIG);
    expect(effects.newOutcomes).toHaveLength(1);
    expect(effects.newOutcomes[0]?.result.status).toBe('closed');
    expect(effects.newSignals).toEqual([]);
    expect(reconcile(snapshot, applied(recorded, effects), T, CONFIG).newOutcomes).toEqual([]);
  });

  it('con el bot caído, la señal y su resultado llegan juntos en el primer recálculo', () => {
    const T = SIGNAL_T + 2 * HOUR_MS;
    const effects = reconcile(snapshotOf([FIRST], T), EMPTY, T + 3_600_000, CONFIG);
    expect(effects.newSignals).toHaveLength(1);
    expect(effects.newSignals[0]?.late).toBe(true);
    expect(effects.newOutcomes).toHaveLength(1);
  });

  it('una operación cuya señal no está registrada ni sale en el recálculo no genera resultado', () => {
    const T = SIGNAL_T + 2 * HOUR_MS;
    const snapshot = { ...snapshotOf([FIRST], T), advice: [] };
    expect(reconcile(snapshot, EMPTY, T, CONFIG).newOutcomes).toEqual([]);
  });
});

describe('aviso de cierre recomendado', () => {
  const open: Cycle = { ...FIRST, after: 'flat' };
  const closeAt = (() => {
    const bars = waveAfter(cycleBars([open]), 200);
    const full = rawFrom1h(SYMBOL, bars);
    // Se busca el primer cierre con cierre programado.
    for (let h = 297; h < bars.length; h += 1) {
      const T = T0 + h * HOUR_MS;
      const raw = {
        [SYMBOL]: {
          ...full,
          candles1h: full.candles1h.filter((c) => c.openTime + HOUR_MS <= T),
          candles4h: full.candles4h.filter((c) => c.openTime + 4 * HOUR_MS <= T),
          candles1d: full.candles1d.filter((c) => c.openTime + DAY_MS <= T),
        },
      };
      if (replayRun(raw, run, T).scheduledCloses.length > 0) return T;
    }
    throw new Error('el escenario no programa un cierre');
  })();

  it('avisa una sola vez por señal', () => {
    const snapshot = snapshotOf([open], closeAt, 200);
    const recorded: Recorded = { signals: [{ symbol: SYMBOL, strategy: 'dca', decidedAt: SIGNAL_T, status: 'approved', side: 'long', closeAlerted: false, hasOutcome: false }] };
    const effects = reconcile(snapshot, recorded, closeAt, CONFIG);
    expect(effects.closeAlerts).toEqual([
      { key: { symbol: SYMBOL, strategy: 'dca', decidedAt: SIGNAL_T }, reason: 'close_signal', decidedAt: closeAt },
    ]);
    expect(reconcile(snapshot, applied(recorded, effects), closeAt, CONFIG).closeAlerts).toEqual([]);
  });
});

describe('divergencias e idempotencia', () => {
  it('una señal registrada que el recálculo ya no produce se informa sin borrarla', () => {
    const snapshot = snapshotOf([FIRST], SIGNAL_T);
    const ghost = { symbol: SYMBOL, strategy: 'dca' as const, decidedAt: T0 + 100 * HOUR_MS };
    const recorded: Recorded = { signals: [{ ...ghost, status: 'approved', side: 'long', closeAlerted: false, hasOutcome: false }] };
    const effects = reconcile(snapshot, recorded, SIGNAL_T, CONFIG);
    expect(effects.divergences).toEqual([{ key: ghost, recorded: { status: 'approved', side: 'long' }, current: null }]);
  });

  it('una señal registrada posterior al cierre evaluado no es divergencia', () => {
    const snapshot = snapshotOf([FIRST], SIGNAL_T);
    const future = { symbol: SYMBOL, strategy: 'dca' as const, decidedAt: SIGNAL_T + HOUR_MS };
    const effects = reconcile(snapshot, { signals: [{ ...future, status: 'approved', side: 'long', closeAlerted: false, hasOutcome: false }] }, SIGNAL_T, CONFIG);
    expect(effects.divergences).toEqual([]);
  });

  it('aplicar los efectos y recalcular en cada cierre no repite nada', () => {
    let recorded = EMPTY;
    const seen = { signals: 0, outcomes: 0 };
    for (let h = 1; h <= 310; h += 1) {
      const T = T0 + h * HOUR_MS;
      const effects = reconcile(snapshotOf([FIRST, { trend: 5, pullback: 3, after: 'tp' }], T), recorded, T, CONFIG);
      seen.signals += effects.newSignals.length;
      seen.outcomes += effects.newOutcomes.length;
      expect(effects.divergences).toEqual([]);
      recorded = applied(recorded, effects);
    }
    expect(seen.signals).toBe(recorded.signals.length);
    expect(seen.outcomes).toBeGreaterThan(0);
    expect(recorded.signals.filter((s) => !s.hasOutcome && s.decidedAt < T0 + 290 * HOUR_MS)).toEqual([]);
  });
});
