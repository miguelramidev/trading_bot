// Prueba los casos borde de las opciones `live` del motor (TB-35) con el motor real, sin armar nada a mano: las entradas que no se abren
// (`droppedEntries`: vela faltante del par, base que queda en cantidad 0) y los huecos de velas (`skipped_gap`, de 1h y de 4h), con su
// contexto de mercado guardado en `LiveState.advice`.
import { describe, expect, it } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import type { Candle } from '../exchange/types.js';
import {
  HOUR_MS,
  T0,
  cycleBars,
  fastRegimeConfig,
  rawFrom1h,
  type Bar,
  type Cycle,
} from '../../tests/helpers/backtest-scenarios.js';
import { assembleSymbolData, type RawSymbolData } from './assemble.js';
import { runBacktest, type RunResult, type RunSpec } from './engine.js';

const SOL = 'SOLUSDT';
const ETH = 'ETHUSDT';
const FIRST: Cycle = { trend: 289, pullback: 6, after: 'flat' };
const SIGNAL_T = T0 + 296 * HOUR_MS;

const spec = (bars: readonly Bar[], symbols: readonly string[], over: Partial<RunSpec> = {}): RunSpec => ({
  period: { from: T0, to: (bars[bars.length - 1] as Bar).openTime + HOUR_MS },
  strategies: ['dca'],
  symbols,
  configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig },
  costs: { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 },
  capitalMode: 'fixed',
  account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
  live: { recordAdvice: true, keepOpenAtEnd: true },
  ...over,
});

const without = (raw: RawSymbolData, drop: (c: Candle) => boolean): RawSymbolData => ({ ...raw, candles1h: raw.candles1h.filter((c) => !drop(c)) });
const data = (symbol: string, raw: RawSymbolData) => assembleSymbolData(symbol, raw, fastRegimeConfig);

function liveOf(result: RunResult) {
  if (result.live === undefined) throw new Error('el motor no devolvió `live`');
  return result.live;
}

describe('droppedEntries: la entrada aprobada que no se abre', () => {
  const bars = cycleBars([FIRST]);
  // ETH mantiene la grilla de tiempo: su vela de SIGNAL_T existe aunque la de SOL no.
  const eth = rawFrom1h(ETH, bars);

  it('con la vela de apertura del par faltante, la entrada queda como no abierta, se cuenta y no hay posición', () => {
    const sol = without(rawFrom1h(SOL, bars), (c) => c.openTime === SIGNAL_T);
    const result = runBacktest({ [SOL]: data(SOL, sol), [ETH]: data(ETH, eth) }, spec(bars, [SOL, ETH]));
    const live = liveOf(result);
    expect(live.advice.filter((a) => a.advice.kind === 'signal' && a.symbol === SOL).map((a) => a.t)).toEqual([SIGNAL_T]);
    expect(live.droppedEntries).toEqual([{ symbol: SOL, strategy: 'dca', decidedAt: SIGNAL_T }]);
    expect(result.dataNotes.entriesDropped).toBe(1);
    expect(live.open).toEqual([]);
    expect(live.scheduledEntries).toEqual([]);
    expect(result.trades).toEqual([]);
  });

  it('con la base en cantidad 0 (la apertura siguiente sube tanto que el paso del par no alcanza), no abre y lo registra', () => {
    const raw = rawFrom1h(SOL, bars);
    const spike = (c: Candle): Candle => (c.openTime === SIGNAL_T ? { ...c, open: 5e7, high: 6e7, low: 5e7, close: 5e7 } : c);
    const result = runBacktest({ [SOL]: data(SOL, { ...raw, candles1h: raw.candles1h.map(spike) }) }, spec(bars, [SOL]));
    const live = liveOf(result);
    expect(live.droppedEntries).toEqual([{ symbol: SOL, strategy: 'dca', decidedAt: SIGNAL_T }]);
    expect(result.dataNotes.entriesDropped).toBe(1);
    expect(live.open).toEqual([]);
  });

  it('sin `live` el mismo caso cuenta `entriesDropped` igual (la cuenta no depende de la opción)', () => {
    const sol = without(rawFrom1h(SOL, bars), (c) => c.openTime === SIGNAL_T);
    const result = runBacktest({ [SOL]: data(SOL, sol), [ETH]: data(ETH, eth) }, spec(bars, [SOL, ETH], { live: undefined }));
    expect(result.dataNotes.entriesDropped).toBe(1);
    expect('live' in result).toBe(false);
  });

  it('una entrada abierta con normalidad no aparece en droppedEntries', () => {
    const result = runBacktest({ [SOL]: data(SOL, rawFrom1h(SOL, bars)) }, spec(bars, [SOL]));
    expect(liveOf(result).droppedEntries).toEqual([]);
    expect(liveOf(result).open).toHaveLength(1);
  });
});

describe('skipped_gap salido del motor', () => {
  const bars = cycleBars([FIRST]);
  const hole = (bars[100] as Bar).openTime;

  it('un hueco de velas de 1h en la ventana produce evaluaciones saltadas, con régimen, tendencia diaria y precio de decisión', () => {
    const sol = without(rawFrom1h(SOL, bars), (c) => c.openTime === hole);
    const result = runBacktest({ [SOL]: data(SOL, sol) }, spec(bars, [SOL]));
    const gaps = liveOf(result).advice.filter((a) => a.advice.kind === 'skipped_gap');
    expect(gaps.length).toBeGreaterThan(0);
    for (const gap of gaps) {
      expect(gap).toMatchObject({ symbol: SOL, strategy: 'dca', advice: { kind: 'skipped_gap' }, dailyTrend: 'alcista' });
      expect(gap.regime).toMatch(/^tendencia_/);
      expect(gap.decisionPrice).toBeGreaterThan(0);
    }
    // Cada hueco guardado es también un evento `skipped_gap` de las señales (misma cuenta y mismos cierres).
    const events = result.signals.filter((s) => s.outcome === 'skipped_gap').map((s) => s.t);
    expect(gaps.map((g) => g.t)).toEqual(events);
    // Con la ventana rota no hay señal aprobada ni posición.
    expect(result.signals.some((s) => s.outcome === 'taken')).toBe(false);
    expect(liveOf(result).open).toEqual([]);
  });

  it('un hueco de velas de 4h (último cierre de 4h desactualizado) también salta la evaluación', () => {
    const raw = rawFrom1h(SOL, bars);
    const lastBlock = Math.floor((SIGNAL_T - HOUR_MS - T0) / (4 * HOUR_MS)) * 4 * HOUR_MS + T0 - 4 * HOUR_MS;
    const missing4h = { ...raw, candles4h: raw.candles4h.filter((c) => c.openTime !== lastBlock) };
    const result = runBacktest({ [SOL]: data(SOL, missing4h) }, spec(bars, [SOL]));
    const gaps = liveOf(result).advice.filter((a) => a.advice.kind === 'skipped_gap');
    expect(gaps.length).toBeGreaterThan(0);
    expect(result.signals.filter((s) => s.outcome === 'skipped_gap')).toHaveLength(gaps.length);
  });

  it('sin hueco no hay ningún skipped_gap', () => {
    const result = runBacktest({ [SOL]: data(SOL, rawFrom1h(SOL, bars)) }, spec(bars, [SOL]));
    expect(liveOf(result).advice.some((a) => a.advice.kind === 'skipped_gap')).toBe(false);
  });
});

describe('contexto guardado por evaluación', () => {
  it('el precio de decisión de cada evaluación es el cierre de su vela de 1h (nunca el de la vela siguiente)', () => {
    const bars = cycleBars([FIRST]);
    const closes = new Map(rawFrom1h(SOL, bars).candles1h.map((c) => [c.openTime + HOUR_MS, c.close]));
    const result = runBacktest({ [SOL]: data(SOL, rawFrom1h(SOL, bars)) }, spec(bars, [SOL]));
    const advice = liveOf(result).advice;
    expect(advice.length).toBeGreaterThan(0);
    for (const item of advice) expect(item.decisionPrice).toBe(closes.get(item.t));
  });
});
