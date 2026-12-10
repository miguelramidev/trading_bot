// Prueba `replayRun` (TB-35) en los casos difíciles de la paridad con `runBacktest`: varios pares, un hueco de velas, un día con el límite
// de pérdidas seguidas alcanzado y una entrada que no se abre; además, que no mira velas posteriores a T (se le pasan velas futuras
// con valores extremos y el estado en T no cambia) y que es puro (ni reloj ni azar). En cada cierre de 1h, mismas señales y operaciones.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig, type RiskConfig } from '../config/risk.js';
import { defaultTrendConfig } from '../config/trend.js';
import { HOUR_MS, T0, cycleBars, fastRegimeConfig, rawFrom1h, waveAfter, type Bar, type Cycle } from '../../tests/helpers/backtest-scenarios.js';
import { assembleSymbolData, type RawSymbolData } from '../backtest/assemble.js';
import { runBacktest, type BacktestTrade } from '../backtest/engine.js';
import { replayRun, type PaperRun } from './replay.js';

const SOL = 'SOLUSDT';
const ETH = 'ETHUSDT';
const DAY_MS = 24 * HOUR_MS;
const COSTS = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 };
const STOP: Cycle = { trend: 289, pullback: 6, after: 'stop' };
const SECOND: Cycle = { trend: 5, pullback: 3, after: 'tp' };
const SIGNAL_T = T0 + 296 * HOUR_MS;

function runOf(symbols: readonly string[], risk: Partial<RiskConfig> = {}): PaperRun {
  return {
    startedAt: T0,
    symbols,
    strategies: ['dca'],
    configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: { ...defaultRiskConfig, ...risk } },
    costs: COSTS,
    account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
    regimeConfig: fastRegimeConfig,
    trendConfig: defaultTrendConfig,
  };
}

type Raws = Readonly<Record<string, RawSymbolData>>;

/** Lo que existe en el cierre T: solo velas y funding cerrados hasta T. */
function rawAt(full: Raws, T: number): Raws {
  return Object.fromEntries(
    Object.entries(full).map(([symbol, raw]) => [
      symbol,
      {
        ...raw,
        candles1h: raw.candles1h.filter((c) => c.openTime + HOUR_MS <= T),
        candles4h: raw.candles4h.filter((c) => c.openTime + 4 * HOUR_MS <= T),
        candles1d: raw.candles1d.filter((c) => c.openTime + DAY_MS <= T),
        funding: raw.funding.filter((row) => row.fundingTime <= T),
      },
    ]),
  );
}

const withoutEntryPrice = (trade: BacktestTrade): Omit<BacktestTrade, 'entryPrice'> => {
  const copy: Partial<BacktestTrade> = { ...trade };
  delete copy.entryPrice;
  delete copy.decidedAt;
  return copy as Omit<BacktestTrade, 'entryPrice'>;
};

const endOf = (bars: readonly Bar[]): number => (bars[bars.length - 1] as Bar).openTime + HOUR_MS;

/** Verifica en cada cierre de 1h que el papel da lo mismo que el backtest del mismo período, y devuelve la corrida completa. */
function expectParity(full: Raws, run: PaperRun, end: number) {
  const data = Object.fromEntries(Object.entries(full).map(([symbol, raw]) => [symbol, assembleSymbolData(symbol, raw, fastRegimeConfig)]));
  const backtest = runBacktest(data, { ...run, period: { from: T0, to: end }, capitalMode: 'fixed' });
  for (let T = T0 + HOUR_MS; T <= end; T += HOUR_MS) {
    const snapshot = replayRun(rawAt(full, T), run, T);
    expect(snapshot.signals, `señales en ${T}`).toEqual(backtest.signals.filter((s) => s.t <= T));
    expect(snapshot.trades.map(withoutEntryPrice), `operaciones en ${T}`).toEqual(backtest.trades.filter((t) => t.closedAt <= T && t.exitReason !== 'end_of_data'));
  }
  return backtest;
}

describe('paridad con varios pares', () => {
  it('con dos pares que señalan a la vez, el segundo se rechaza por el límite de bots y el papel iguala al backtest en cada cierre', () => {
    const bars = cycleBars([STOP, SECOND]);
    const full = { [SOL]: rawFrom1h(SOL, bars), [ETH]: rawFrom1h(ETH, bars) };
    const backtest = expectParity(full, runOf([SOL, ETH]), endOf(bars));
    expect(backtest.signals.some((s) => s.symbol === SOL && s.outcome === 'taken')).toBe(true);
    expect(backtest.signals.some((s) => s.symbol === ETH && s.outcome === 'risk_rejected')).toBe(true);
    const snapshot = replayRun(rawAt(full, SIGNAL_T), runOf([SOL, ETH]), SIGNAL_T);
    const kinds = snapshot.advice.filter((a) => a.t === SIGNAL_T).map((a) => `${a.symbol}:${a.advice.kind}`);
    expect(kinds).toEqual([`${SOL}:signal`, `${ETH}:risk_rejected`]);
  });
});

describe('paridad con un hueco de velas', () => {
  it('con una vela de 1h faltante, el papel iguala al backtest y las evaluaciones saltadas salen con el hueco', () => {
    const bars = cycleBars([STOP, SECOND]);
    const raw = rawFrom1h(SOL, bars);
    const hole = (bars[100] as Bar).openTime;
    const full = { [SOL]: { ...raw, candles1h: raw.candles1h.filter((c) => c.openTime !== hole) } };
    const backtest = expectParity(full, runOf([SOL]), endOf(bars));
    expect(backtest.signals.some((s) => s.outcome === 'skipped_gap')).toBe(true);
    const snapshot = replayRun(rawAt(full, endOf(bars)), runOf([SOL]), endOf(bars));
    expect(snapshot.advice.filter((a) => a.advice.kind === 'skipped_gap')).toHaveLength(backtest.signals.filter((s) => s.outcome === 'skipped_gap').length);
  });
});

describe('paridad con el límite de pérdidas seguidas del día', () => {
  const bars = cycleBars([STOP, SECOND]);
  const full = { [SOL]: rawFrom1h(SOL, bars) };
  const run = runOf([SOL], { maxConsecutiveLossesPerDay: 1 });
  const stopT = T0 + 298 * HOUR_MS;

  it('tras la pérdida del stop, la segunda señal del mismo día se rechaza por el límite y el papel iguala al backtest', () => {
    const backtest = expectParity(full, run, endOf(bars));
    expect(backtest.trades.map((t) => t.exitReason)).toEqual(['stop']);
    const rejected = backtest.signals.filter((s) => s.outcome === 'risk_rejected');
    expect(rejected.map((s) => (s as { code?: string }).code)).toContain('risk:daily_losses');
  });

  it('el estado del día (`day.todayResults`, "resultados cerrados en el día UTC de t") lleva la pérdida y no arrastra la del día anterior', () => {
    const sameDay = replayRun(rawAt(full, stopT + 2 * HOUR_MS), run, stopT + 2 * HOUR_MS);
    expect(sameDay.day.todayResults).toHaveLength(1);
    expect(sameDay.day.todayResults[0]?.outcome).toBe('loss');
    const nextMidnight = T0 + 13 * DAY_MS;
    const bigger = cycleBars([STOP, SECOND]);
    const extended = waveAfter(bigger, 20);
    const nextDay = replayRun(rawAt({ [SOL]: rawFrom1h(SOL, extended) }, nextMidnight + HOUR_MS), run, nextMidnight + HOUR_MS);
    expect(nextDay.day.todayResults).toEqual([]);
  });
});

describe('sin mirar el futuro', () => {
  const open: Cycle = { ...STOP, after: 'flat' };
  const bars = waveAfter(cycleBars([open]), 40);
  const clean = { [SOL]: rawFrom1h(SOL, bars) };
  const run = runOf([SOL]);

  /** Las mismas velas, pero todo lo posterior a T (incluidas las velas de 4h y de 1d que aún no cerraron en T) con valores extremos. */
  function poisoned(T: number): Raws {
    const raw = clean[SOL];
    if (raw === undefined) throw new Error('sin velas');
    const crazy = <C extends { openTime: number }>(c: C, bad: boolean): C =>
      bad ? { ...c, open: 9e6, high: 9e7, low: 1e-6, close: 1e-6 } : c;
    return {
      [SOL]: {
        ...raw,
        candles1h: raw.candles1h.map((c) => crazy(c, c.openTime >= T)),
        candles4h: raw.candles4h.map((c) => crazy(c, c.openTime + 4 * HOUR_MS > T)),
        candles1d: raw.candles1d.map((c) => crazy(c, c.openTime + DAY_MS > T)),
        funding: [...raw.funding, { symbol: SOL, fundingTime: T + 1, fundingRate: 0.5, markPrice: 9e6 }],
      },
    };
  }

  it('las velas posteriores a T con valores extremos no cambian el estado en T (señal, posición abierta, cierre de 4h y siguientes)', () => {
    const cuts = [SIGNAL_T - HOUR_MS, SIGNAL_T, SIGNAL_T + HOUR_MS, SIGNAL_T + 2 * HOUR_MS, SIGNAL_T + 4 * HOUR_MS, SIGNAL_T + 9 * HOUR_MS, SIGNAL_T + 30 * HOUR_MS];
    for (const T of cuts) {
      const expected = replayRun(rawAt(clean, T), run, T);
      const withFuture = replayRun(poisoned(T), run, T);
      expect(withFuture, `en ${T}`).toEqual(expected);
    }
  });

  it('el escenario de las velas extremas sí las trae (el control no es vacío) y hay posición para comparar', () => {
    const T = SIGNAL_T + 2 * HOUR_MS;
    const future = poisoned(T)[SOL] as RawSymbolData;
    expect(future.candles1h.filter((c) => c.openTime >= T).every((c) => c.high === 9e7)).toBe(true);
    expect(future.candles1h.some((c) => c.openTime >= T)).toBe(true);
    expect(replayRun(rawAt(clean, T), run, T).open).toHaveLength(1);
  });
});

describe('una entrada aprobada que no se abre', () => {
  it('aparece en notOpened sin posición abierta ni operación, y el papel iguala al backtest', () => {
    const bars = cycleBars([STOP]);
    const raw = rawFrom1h(SOL, bars);
    // ETH mantiene la grilla de tiempo; SOL no tiene la vela de apertura de la entrada.
    const full = { [SOL]: { ...raw, candles1h: raw.candles1h.filter((c) => c.openTime !== SIGNAL_T) }, [ETH]: rawFrom1h(ETH, bars) };
    const run = runOf([SOL, ETH]);
    const T = SIGNAL_T + 3 * HOUR_MS;
    const snapshot = replayRun(rawAt(full, T), run, T);
    expect(snapshot.notOpened).toEqual([{ symbol: SOL, strategy: 'dca', decidedAt: SIGNAL_T }]);
    expect(snapshot.open).toEqual([]);
    expect(snapshot.trades).toEqual([]);
    expect(snapshot.scheduledEntries).toEqual([]);
    expectParity(full, run, endOf(bars));
  });
});

describe('funciones puras', () => {
  const bars = cycleBars([{ ...STOP, after: 'flat' }]);
  const full = { [SOL]: rawFrom1h(SOL, bars) };
  const T = SIGNAL_T + 2 * HOUR_MS;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('el resultado no depende del reloj del sistema ni del azar', () => {
    const run = runOf([SOL]);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2001-02-03T04:05:06Z'));
    const early = replayRun(rawAt(full, T), run, T);
    vi.setSystemTime(new Date('2099-12-31T23:59:59Z'));
    const late = replayRun(rawAt(full, T), run, T);
    expect(late).toEqual(early);
    expect(early.open).toHaveLength(1);
    vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('usó Math.random');
    });
    expect(replayRun(rawAt(full, T), run, T)).toEqual(early);
  });

  it('el código de replay y reconcile no llama a Date.now, new Date ni Math.random', () => {
    for (const file of ['replay.ts', 'reconcile.ts']) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
      expect(source, file).not.toMatch(/Date\.now|new Date\(|Math\.random|performance\.now/);
    }
  });

  it('no modifica las velas que recibe', () => {
    const input = rawAt(full, T);
    const before = JSON.stringify(input);
    replayRun(input, runOf([SOL]), T);
    expect(JSON.stringify(input)).toBe(before);
  });
});
