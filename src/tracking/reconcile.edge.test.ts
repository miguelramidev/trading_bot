// Prueba los bordes de `reconcile` (TB-35) con snapshots reales de `replayRun`: el borde exacto de `lateAfterMs`, una caída que deja
// señales y resultados juntos, divergencias, que aplicar los efectos en cada cierre T con varios pares nunca repite nada, que no toca
// lo que recibe, y la señal cuya entrada se abre una vela tarde por un hueco (su resultado no se tiene que perder).
import { describe, expect, it } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import { defaultTrendConfig } from '../config/trend.js';
import { HOUR_MS, T0, cycleBars, fastRegimeConfig, rawFrom1h, waveAfter, type Bar, type Cycle } from '../../tests/helpers/backtest-scenarios.js';
import type { RawSymbolData } from '../backtest/assemble.js';
import { reconcile, signalKeyId, type Effects, type Recorded, type RecordedSignal } from './reconcile.js';
import { replayRun, type PaperRun, type PaperSnapshot } from './replay.js';

const SOL = 'SOLUSDT';
const ETH = 'ETHUSDT';
const DAY_MS = 24 * HOUR_MS;
const CONFIG = { lateAfterMs: 120_000 };
const OPEN: Cycle = { trend: 289, pullback: 6, after: 'flat' };
const STOP: Cycle = { trend: 289, pullback: 6, after: 'stop' };
const SIGNAL_T = T0 + 296 * HOUR_MS;
const EMPTY: Recorded = { signals: [] };

const runOf = (symbols: readonly string[]): PaperRun => ({
  startedAt: T0,
  symbols,
  strategies: ['dca'],
  configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig },
  costs: { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 },
  account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
  regimeConfig: fastRegimeConfig,
  trendConfig: defaultTrendConfig,
});

type Raws = Readonly<Record<string, RawSymbolData>>;

function rawAt(full: Raws, T: number): Raws {
  return Object.fromEntries(
    Object.entries(full).map(([symbol, raw]) => [
      symbol,
      {
        ...raw,
        candles1h: raw.candles1h.filter((c) => c.openTime + HOUR_MS <= T),
        candles4h: raw.candles4h.filter((c) => c.openTime + 4 * HOUR_MS <= T),
        candles1d: raw.candles1d.filter((c) => c.openTime + DAY_MS <= T),
      },
    ]),
  );
}

const both = (bars: readonly Bar[]): Raws => ({ [SOL]: rawFrom1h(SOL, bars), [ETH]: rawFrom1h(ETH, bars) });
const snapshotAt = (full: Raws, run: PaperRun, T: number): PaperSnapshot => replayRun(rawAt(full, T), run, T);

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

const nothing: Effects = { newSignals: [], newOutcomes: [], closeAlerts: [], divergences: [] };

describe('borde exacto de lateAfterMs', () => {
  const snapshot = snapshotAt(both(cycleBars([OPEN])), runOf([SOL]), SIGNAL_T);
  const lateOf = (now: number, lateAfterMs: number) => reconcile(snapshot, EMPTY, now, { lateAfterMs }).newSignals.find((s) => s.status === 'approved')?.late;

  it('justo en el límite no es atrasada y un milisegundo después sí', () => {
    expect(lateOf(SIGNAL_T + 120_000, 120_000)).toBe(false);
    expect(lateOf(SIGNAL_T + 120_001, 120_000)).toBe(true);
  });

  it('con lateAfterMs en 0, registrar en el mismo instante no es atrasada y un milisegundo después sí', () => {
    expect(lateOf(SIGNAL_T, 0)).toBe(false);
    expect(lateOf(SIGNAL_T + 1, 0)).toBe(true);
  });

  it('con el reloj adelantado respecto de T (hora actual anterior al cierre) no es atrasada', () => {
    expect(lateOf(SIGNAL_T - 5_000, 120_000)).toBe(false);
  });
});

describe('caída del bot', () => {
  it('tras varios cierres sin recalcular, las señales y los resultados llegan juntos, sin resultados de rechazadas ni de posiciones abiertas', () => {
    const bars = cycleBars([STOP, { trend: 5, pullback: 3, after: 'flat' }]);
    const full = both(bars);
    const T = T0 + bars.length * HOUR_MS;
    const snapshot = snapshotAt(full, runOf([SOL, ETH]), T);
    const effects = reconcile(snapshot, EMPTY, T + 6 * HOUR_MS, CONFIG);
    expect(effects.newSignals).toHaveLength(snapshot.advice.length);
    expect(effects.newSignals.every((s) => s.late)).toBe(true);
    expect(effects.newSignals.filter((s) => s.notify).map((s) => `${s.key.symbol}@${s.key.decidedAt}`)).toEqual(
      snapshot.advice.filter((a) => a.advice.kind === 'signal').map((a) => `${a.symbol}@${a.t}`),
    );
    // Un resultado por operación cerrada y ninguno por la señal que sigue abierta ni por las rechazadas.
    expect(effects.newOutcomes.map((o) => o.result.status)).toEqual(['closed']);
    expect(effects.newOutcomes[0]?.key).toEqual({ symbol: SOL, strategy: 'dca', decidedAt: SIGNAL_T });
    expect(snapshot.open).toHaveLength(1);
    expect(effects.divergences).toEqual([]);
    expect(reconcile(snapshot, applied(EMPTY, effects), T + 7 * HOUR_MS, CONFIG)).toEqual(nothing);
  });
});

describe('divergencias', () => {
  const snapshot = snapshotAt(both(cycleBars([OPEN])), runOf([SOL]), SIGNAL_T);
  const ghost = (over: Partial<RecordedSignal> = {}): RecordedSignal => ({ symbol: SOL, strategy: 'dca', decidedAt: T0 + 100 * HOUR_MS, status: 'approved', side: 'long', closeAlerted: false, hasOutcome: false, ...over });

  it('una señal registrada en el mismo cierre T evaluado que el recálculo no produce es divergencia (el borde incluye a T)', () => {
    const recorded = { signals: [ghost({ symbol: ETH, decidedAt: SIGNAL_T })] };
    expect(reconcile(snapshot, recorded, SIGNAL_T, CONFIG).divergences).toEqual([{ key: { symbol: ETH, strategy: 'dca', decidedAt: SIGNAL_T }, recorded: { status: 'approved', side: 'long' }, current: null }]);
  });

  it('una divergencia no genera resultados ni avisos, no se inserta de nuevo y las señales nuevas siguen saliendo', () => {
    const effects = reconcile(snapshot, { signals: [ghost()] }, SIGNAL_T, CONFIG);
    expect(effects.divergences).toHaveLength(1);
    expect(effects.newOutcomes).toEqual([]);
    expect(effects.closeAlerts).toEqual([]);
    expect(effects.newSignals.some((s) => s.key.decidedAt === ghost().decidedAt)).toBe(false);
    expect(effects.newSignals.some((s) => s.status === 'approved')).toBe(true);
  });

  it('lo registrado que el recálculo sí produce no es divergencia, aunque ya tenga resultado y aviso', () => {
    const recorded = { signals: [ghost({ decidedAt: SIGNAL_T, status: 'approved', side: 'long', closeAlerted: true, hasOutcome: true })] };
    expect(reconcile(snapshot, recorded, SIGNAL_T, CONFIG).divergences).toEqual([]);
  });
});

describe('aplicar los efectos en cada cierre T con varios pares', () => {
  const bars = waveAfter(cycleBars([OPEN]), 200);
  const full = both(bars);
  const run = runOf([SOL, ETH]);
  const closeAt = (() => {
    for (let h = 297; h < bars.length; h += 1) {
      if (snapshotAt(full, run, T0 + h * HOUR_MS).scheduledCloses.length > 0) return T0 + h * HOUR_MS;
    }
    throw new Error('el escenario no programa un cierre');
  })();

  it('nunca repite una señal, un resultado ni un aviso, y no deja afuera nada de lo que el recálculo produce', () => {
    let recorded = EMPTY;
    const signalKeys: string[] = [];
    const outcomeKeys: string[] = [];
    const alertKeys: string[] = [];
    let last: PaperSnapshot | undefined;
    for (let T = SIGNAL_T - 3 * HOUR_MS; T <= closeAt + 6 * HOUR_MS; T += HOUR_MS) {
      last = snapshotAt(full, run, T);
      const effects = reconcile(last, recorded, T + 1_000, CONFIG);
      signalKeys.push(...effects.newSignals.map((s) => signalKeyId(s.key)));
      outcomeKeys.push(...effects.newOutcomes.map((o) => signalKeyId(o.key)));
      alertKeys.push(...effects.closeAlerts.map((a) => signalKeyId(a.key)));
      expect(effects.divergences, `divergencias en ${T}`).toEqual([]);
      recorded = applied(recorded, effects);
      // Repetir en el mismo T con lo ya aplicado no devuelve nada.
      expect(reconcile(last, recorded, T + 2_000, CONFIG), `repetición en ${T}`).toEqual(nothing);
    }
    expect(new Set(signalKeys).size).toBe(signalKeys.length);
    expect(new Set(outcomeKeys).size).toBe(outcomeKeys.length);
    expect(new Set(alertKeys).size).toBe(alertKeys.length);
    expect(signalKeys).toHaveLength(last?.advice.length ?? -1);
    expect(alertKeys).toEqual([`${SOL}|dca|${SIGNAL_T}`]);
    expect(signalKeys).toContain(`${SOL}|dca|${SIGNAL_T}`);
  });

  it('con el reinicio del bot en cualquier punto (lo registrado se vuelve a cargar) tampoco repite', () => {
    const times = [SIGNAL_T, SIGNAL_T + HOUR_MS, closeAt, closeAt + HOUR_MS];
    let recorded = EMPTY;
    for (const T of times) {
      const effects = reconcile(snapshotAt(full, run, T), recorded, T, CONFIG);
      recorded = applied({ signals: recorded.signals.map((s) => ({ ...s })) }, effects);
      expect(reconcile(snapshotAt(full, run, T), recorded, T, CONFIG)).toEqual(nothing);
    }
  });
});

describe('pureza', () => {
  it('no modifica el snapshot ni lo registrado que recibe, y da el mismo resultado al repetirse', () => {
    const snapshot = snapshotAt(both(cycleBars([STOP])), runOf([SOL]), SIGNAL_T + 2 * HOUR_MS);
    const recorded: Recorded = { signals: [{ symbol: SOL, strategy: 'dca', decidedAt: T0 + 5 * HOUR_MS, status: 'approved', side: 'long', closeAlerted: false, hasOutcome: false }] };
    const before = JSON.stringify({ snapshot, recorded });
    const first = reconcile(snapshot, recorded, SIGNAL_T + 3 * HOUR_MS, CONFIG);
    const second = reconcile(snapshot, recorded, SIGNAL_T + 3 * HOUR_MS, CONFIG);
    expect(JSON.stringify({ snapshot, recorded })).toBe(before);
    expect(second).toEqual(first);
  });
});

describe('señal cuya entrada se abre una vela tarde por un hueco', () => {
  it('el resultado de la operación se registra contra la señal que la originó (no se pierde por abrir en otra vela)', () => {
    const bars = cycleBars([STOP]);
    const raw = rawFrom1h(SOL, bars);
    // Sin la vela de apertura de la entrada y con un solo par, la entrada se abre en la vela siguiente (a las 297 h).
    const full = { [SOL]: { ...raw, candles1h: raw.candles1h.filter((c) => c.openTime !== SIGNAL_T) } };
    const T = SIGNAL_T + 3 * HOUR_MS;
    const snapshot = snapshotAt(full, runOf([SOL]), T);
    expect(snapshot.trades).toHaveLength(1);
    const effects = reconcile(snapshot, EMPTY, T, CONFIG);
    expect(effects.newSignals.filter((s) => s.status === 'approved').map((s) => s.key.decidedAt)).toEqual([SIGNAL_T]);
    expect(effects.newOutcomes.map((o) => o.key)).toEqual([{ symbol: SOL, strategy: 'dca', decidedAt: SIGNAL_T }]);
  });
});
