// Prueba que el backtest sin `live` no cambió con TB-35: varios escenarios del DCA (corrida suelta con `runSingle`, cuenta fija y escalera,
// dos pares, funding y un hueco de velas) dan exactamente las mismas operaciones, señales, patrimonio y métricas que el motor de `main`
// (origin/main 4c5e078). La línea base (tests/fixtures/backtest-main-baseline.json) se generó corriendo este mismo archivo contra una copia
// de `main` con BASELINE_DUMP=<ruta>; acá se compara contra ella. No usa red ni reloj.
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultBreakoutConfig } from '../config/breakout.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import type { FundingRateRow } from '../exchange/types.js';
import {
  HOUR_MS,
  T0,
  aggregate4h,
  cycleBars,
  dailyCandles,
  fastRegimeConfig,
  rawFrom1h,
  toCandle,
  waveAfter,
  type Bar,
  type Cycle,
} from '../../tests/helpers/backtest-scenarios.js';
import { assembleSymbolData } from './data.js';
import { runBacktest, type RunSpec } from './engine.js';
import { runSingle, type StudyConfigs } from './study.js';

const SYMBOL = 'SOLUSDT';
const OTHER = 'ETHUSDT';
const COSTS = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 };
const FIRST: Cycle = { trend: 289, pullback: 6, after: 'tp' };
const STOP: Cycle = { trend: 289, pullback: 6, after: 'stop' };
const SECOND: Cycle = { trend: 5, pullback: 3, after: 'tp' };
const BASELINE_PATH = new URL('../../tests/fixtures/backtest-main-baseline.json', import.meta.url);

const configs: StudyConfigs = {
  grid: defaultGridConfig,
  dca: defaultDcaConfig,
  breakout: defaultBreakoutConfig,
  risk: defaultRiskConfig,
  backtest: defaultBacktestConfig,
};

const endOf = (bars: readonly Bar[]): number => (bars[bars.length - 1] as Bar).openTime + HOUR_MS;
const dataOf = (symbol: string, bars: readonly Bar[], funding: readonly FundingRateRow[] = []) =>
  assembleSymbolData(symbol, rawFrom1h(symbol, bars, funding), fastRegimeConfig);

function spec(bars: readonly Bar[], over: Partial<RunSpec> = {}): RunSpec {
  return {
    period: { from: T0, to: endOf(bars) },
    strategies: ['dca'],
    symbols: [SYMBOL],
    configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig },
    costs: COSTS,
    capitalMode: 'fixed',
    account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
    ...over,
  };
}

function single(bars: readonly Bar[]) {
  return runSingle({ [SYMBOL]: dataOf(SYMBOL, bars) }, { strategies: ['dca'], symbols: [SYMBOL], from: T0, to: endOf(bars) }, configs, 'fixed');
}

/** Velas con un hueco de 1h en la hora 100 (la de 4h sigue completa). */
function withGap(bars: readonly Bar[]) {
  const raw = rawFrom1h(SYMBOL, bars);
  const hole = bars[100] as Bar;
  const gapped = { ...raw, candles1h: raw.candles1h.filter((c) => c.openTime !== hole.openTime) };
  return assembleSymbolData(SYMBOL, gapped, fastRegimeConfig);
}

function scenarios(): Record<string, unknown> {
  const tp = cycleBars([FIRST]);
  const two = cycleBars([STOP, SECOND]);
  const flat = cycleBars([{ ...FIRST, after: 'flat' }]);
  const closeSignal = waveAfter(flat, 200);
  const funding: FundingRateRow[] = [8, 16, 24, 296, 304].map((h) => ({ symbol: SYMBOL, fundingTime: T0 + h * HOUR_MS, fundingRate: 0.00002, markPrice: 150 }));
  const eth = two.map((b) => ({ ...b, open: b.open * 1.1, high: b.high * 1.1, low: b.low * 1.1, close: b.close * 1.1 }));
  const dailyEth = dailyCandles(OTHER, Math.floor(T0 / 86_400_000) * 86_400_000 - 60 * 86_400_000, Array.from({ length: 80 }, (_, i) => 50 + i * 0.5));
  const ethRaw = { ...rawFrom1h(OTHER, eth), candles1d: dailyEth, candles1h: eth.map((b) => toCandle(b, OTHER, '1h')), candles4h: aggregate4h(eth).map((b) => toCandle(b, OTHER, '4h')) };
  return {
    singleTp: single(tp),
    singleStopThenTp: single(two),
    singleOpenAtEnd: single(flat),
    singleCloseSignal: single(closeSignal),
    fixedWithFunding: runBacktest({ [SYMBOL]: dataOf(SYMBOL, tp, funding) }, spec(tp)),
    ladder: runBacktest({ [SYMBOL]: dataOf(SYMBOL, two) }, spec(two, { capitalMode: 'ladder' })),
    twoSymbols: runBacktest(
      { [SYMBOL]: dataOf(SYMBOL, two), [OTHER]: assembleSymbolData(OTHER, ethRaw, fastRegimeConfig) },
      spec(two, { symbols: [SYMBOL, OTHER] }),
    ),
    gap: runBacktest({ [SYMBOL]: withGap(tp) }, spec(tp)),
  };
}

const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe('backtest sin `live`', () => {
  const current = roundTrip(scenarios()) as Record<string, unknown>;
  const dumpTo = process.env.BASELINE_DUMP;
  if (dumpTo !== undefined) writeFileSync(dumpTo, JSON.stringify(current, null, 1));

  it.skipIf(dumpTo !== undefined)('da las mismas operaciones, señales, patrimonio y métricas que el motor de main en cada escenario', () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Record<string, unknown>;
    expect(Object.keys(current)).toEqual(Object.keys(baseline));
    for (const name of Object.keys(baseline)) expect(current[name], name).toEqual(baseline[name]);
  });

  it('los escenarios de la línea base operan de verdad (no es una comparación de resultados vacíos)', () => {
    const results = current as Record<string, { trades?: unknown[]; signals?: unknown[]; all?: { trades?: unknown[] } }>;
    expect(results.fixedWithFunding?.trades?.length).toBeGreaterThan(0);
    expect(results.ladder?.trades?.length).toBeGreaterThan(0);
    expect(results.twoSymbols?.trades?.length).toBeGreaterThan(0);
    expect(results.gap?.signals?.some((s) => (s as { outcome: string }).outcome === 'skipped_gap')).toBe(true);
  });
});
