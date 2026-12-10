// Prueba `replayRun` (TB-35): el recálculo de la corrida con velas hasta T da lo mismo que `runBacktest` del mismo período (paridad:
// mismas señales y mismas operaciones, mismo código en backtest y papel), no mira velas posteriores a T y deja lo abierto sin cerrar.
import { describe, expect, it } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import { defaultTrendConfig } from '../config/trend.js';
import {
  HOUR_MS,
  T0,
  cycleBars,
  fastRegimeConfig,
  rawFrom1h,
  type Bar,
  type Cycle,
} from '../../tests/helpers/backtest-scenarios.js';
import type { RawSymbolData } from '../backtest/assemble.js';
import { assembleSymbolData } from '../backtest/assemble.js';
import { runBacktest, type BacktestTrade } from '../backtest/engine.js';
import { replayRun, type PaperRun } from './replay.js';

const SYMBOL = 'SOLUSDT';
const DAY_MS = 24 * HOUR_MS;
const COSTS = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 };
const FIRST: Cycle = { trend: 289, pullback: 6, after: 'stop' };
const SECOND: Cycle = { trend: 5, pullback: 3, after: 'tp' };

const run: PaperRun = {
  startedAt: T0,
  symbols: [SYMBOL],
  strategies: ['dca'],
  configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig },
  costs: COSTS,
  account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
  regimeConfig: fastRegimeConfig,
  trendConfig: defaultTrendConfig,
};

/** Las velas que existen en el cierre T: solo las cerradas hasta T (como las que tendría el bot en vivo). */
function rawAt(full: RawSymbolData, T: number): Record<string, RawSymbolData> {
  return {
    [SYMBOL]: {
      ...full,
      candles1h: full.candles1h.filter((c) => c.openTime + HOUR_MS <= T),
      candles4h: full.candles4h.filter((c) => c.openTime + 4 * HOUR_MS <= T),
      candles1d: full.candles1d.filter((c) => c.openTime + DAY_MS <= T),
      funding: full.funding.filter((row) => row.fundingTime <= T),
    },
  };
}

function endOf(bars: readonly Bar[]): number {
  const last = bars[bars.length - 1];
  if (last === undefined) throw new Error('sin velas');
  return last.openTime + HOUR_MS;
}

const withoutEntryPrice = (trade: BacktestTrade): Omit<BacktestTrade, 'entryPrice'> => {
  const copy: Partial<BacktestTrade> = { ...trade };
  delete copy.entryPrice;
  delete copy.decidedAt;
  return copy as Omit<BacktestTrade, 'entryPrice'>;
};

describe('paridad con runBacktest', () => {
  const bars = cycleBars([FIRST, SECOND]);
  const full = rawFrom1h(SYMBOL, bars);
  const end = endOf(bars);
  const backtest = runBacktest(
    { [SYMBOL]: assembleSymbolData(SYMBOL, full, fastRegimeConfig) },
    { ...run, period: { from: T0, to: end }, capitalMode: 'fixed' },
  );
  const closes = Array.from({ length: (end - T0) / HOUR_MS }, (_, i) => T0 + (i + 1) * HOUR_MS);

  it('el escenario tiene señales aprobadas y operaciones cerradas', () => {
    expect(backtest.signals.some((s) => s.outcome === 'taken')).toBe(true);
    expect(backtest.trades.length).toBeGreaterThanOrEqual(2);
  });

  it('en cada cierre de 1h, las señales y las operaciones son las del backtest hasta ese cierre', () => {
    for (const T of closes) {
      const snapshot = replayRun(rawAt(full, T), run, T);
      const expectedSignals = backtest.signals.filter((s) => s.t <= T);
      const expectedTrades = backtest.trades.filter((t) => t.closedAt <= T && t.exitReason !== 'end_of_data');
      expect(snapshot.signals, `señales en ${T}`).toEqual(expectedSignals);
      expect(snapshot.trades.map(withoutEntryPrice), `operaciones en ${T}`).toEqual(expectedTrades);
    }
  });

  it('cada operación del papel trae el llenado simulado de la base', () => {
    const snapshot = replayRun(rawAt(full, end), run, end);
    expect(snapshot.trades.length).toBeGreaterThan(0);
    for (const trade of snapshot.trades) expect(trade.entryPrice).toBeGreaterThan(0);
  });

  it('las evaluaciones guardadas coinciden con las señales del motor (aprobadas y rechazadas)', () => {
    const snapshot = replayRun(rawAt(full, end), run, end);
    const fromAdvice = snapshot.advice.map((a) => ({ t: a.t, symbol: a.symbol, strategy: a.strategy, kind: a.advice.kind }));
    const fromSignals = backtest.signals.map((s) => ({
      t: s.t,
      symbol: s.symbol,
      strategy: s.strategy,
      kind: s.outcome === 'taken' ? 'signal' : s.outcome,
    }));
    expect(fromAdvice).toEqual(fromSignals);
    for (const item of snapshot.advice) expect(item.decisionPrice).toBeGreaterThan(0);
  });
});

describe('estado abierto y sin mirar el futuro', () => {
  const open: Cycle = { ...FIRST, after: 'flat' };
  const bars = cycleBars([open]);
  const full = rawFrom1h(SYMBOL, bars);
  const signalT = T0 + 296 * HOUR_MS;

  it('en el cierre de la señal deja la entrada programada y nada abierto', () => {
    const snapshot = replayRun(rawAt(full, signalT), run, signalT);
    expect(snapshot.scheduledEntries).toHaveLength(1);
    expect(snapshot.open).toHaveLength(0);
    expect(snapshot.day.busy).toBe(true);
    expect(snapshot.advice.at(-1)?.advice.kind).toBe('signal');
  });

  it('al cierre siguiente la posición está abierta, con su marca a mercado, y no se cierra al final', () => {
    const T = signalT + HOUR_MS;
    const snapshot = replayRun(rawAt(full, T), run, T);
    expect(snapshot.open).toHaveLength(1);
    expect(snapshot.trades).toHaveLength(0);
    const [position] = snapshot.open;
    expect(position?.entryPrice).toBeGreaterThan(0);
    expect(position?.lastClose).toBeGreaterThan(0);
    expect(typeof position?.unrealizedUsdt).toBe('number');
    expect(snapshot.day.busy).toBe(true);
  });

  it('un cierre posterior no cambia lo que ya se decidió antes (determinista y sin futuro)', () => {
    const T = signalT + 3 * HOUR_MS;
    const a = replayRun(rawAt(full, T), run, T);
    const b = replayRun(rawAt(full, T), run, T);
    expect(b).toEqual(a);
  });

  it('rechaza un cierre anterior al inicio de la corrida y un par sin velas', () => {
    expect(() => replayRun(rawAt(full, T0), run, T0)).toThrow(RangeError);
    expect(() => replayRun({}, run, signalT)).toThrow(/SOLUSDT/);
  });
});
