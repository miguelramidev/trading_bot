// Prueba el contexto de cada operación de la tendencia de 1h (TB-43): hora y día en Asunción (con el horario de verano de cada año), franja
// de 09:00 a 23:00, relación de la tendencia diaria, ATR % y su percentil por tramo, stop y objetivo de la variante A, y el armado completo.
import { describe, expect, it } from 'vitest';
import { defaultTrendPullbackConfig } from '../config/trend-pullback.js';
import { atr } from '../indicators/atr.js';
import type { TrendPlan } from '../strategies/trend-pullback/index.js';
import { aggregate, candles5mFromLegs, mixedLegs, M15_MS } from '../../tests/helpers/intraday-scenarios.js';
import { testFilters } from '../../tests/helpers/backtest-scenarios.js';
import { segmentStarts } from './regime-timeline.js';
import { atrPercentSeries, atrPercentile, atrVariantPrices, buildTrendContext, dailyRelation, localTimeOf } from './trend-context.js';
import type { DirectClosedPosition } from './types.js';

const filters = testFilters('BTCUSDT');

describe('localTimeOf: hora de Asunción', () => {
  it('en enero de 2024 (verano, UTC−3) y en julio de 2022 (invierno, UTC−4)', () => {
    expect(localTimeOf(Date.UTC(2024, 0, 5, 8, 0), 'America/Asuncion')).toEqual({ date: '2024-01-05', time: '05:00', hour: 5, weekday: 'viernes' });
    expect(localTimeOf(Date.UTC(2022, 6, 15, 13, 30), 'America/Asuncion')).toEqual({ date: '2022-07-15', time: '09:30', hour: 9, weekday: 'viernes' });
  });

  it('en 2025 es UTC−3 todo el año (julio incluido)', () => {
    expect(localTimeOf(Date.UTC(2025, 6, 15, 12, 0), 'America/Asuncion').hour).toBe(9);
  });

  it('cruza la medianoche local: 02:30 UTC es 23:30 del día anterior en verano', () => {
    expect(localTimeOf(Date.UTC(2024, 0, 6, 2, 30), 'America/Asuncion')).toEqual({ date: '2024-01-05', time: '23:30', hour: 23, weekday: 'viernes' });
  });

  it('el domingo y el sábado salen con su nombre', () => {
    expect(localTimeOf(Date.UTC(2024, 0, 7, 12, 0), 'America/Asuncion').weekday).toBe('domingo');
    expect(localTimeOf(Date.UTC(2024, 0, 6, 12, 0), 'America/Asuncion').weekday).toBe('sábado');
  });
});

describe('dailyRelation', () => {
  it('el largo va a favor de la alcista y en contra de la bajista; el corto, al revés', () => {
    expect(dailyRelation('alcista', 'long')).toBe('a_favor');
    expect(dailyRelation('bajista', 'long')).toBe('en_contra');
    expect(dailyRelation('bajista', 'short')).toBe('a_favor');
    expect(dailyRelation('alcista', 'short')).toBe('en_contra');
  });

  it('ninguna y sin_datos no tienen relación con el lado', () => {
    expect(dailyRelation('ninguna', 'long')).toBe('ninguna');
    expect(dailyRelation('sin_datos', 'short')).toBe('sin_datos');
  });
});

describe('ATR % y su percentil', () => {
  const candles15m = aggregate(candles5mFromLegs(mixedLegs), '15m');

  it('atrPercentSeries: ATR ÷ cierre, NaN en el calentamiento', () => {
    const starts = segmentStarts(candles15m, M15_MS);
    const series = atrPercentSeries(candles15m, starts, 14);
    const expected = atr(candles15m, 14);
    expect(series).toHaveLength(candles15m.length);
    expect(Number.isNaN(series[12])).toBe(true);
    expect(Number.isFinite(series[13])).toBe(true);
    expect(series[200]).toBeCloseTo((expected[200] ?? NaN) / (candles15m[200]?.close ?? NaN), 12);
  });

  it('atrPercentSeries: después de un hueco el calentamiento empieza de nuevo', () => {
    const holed = candles15m.filter((_, i) => i !== 100);
    const series = atrPercentSeries(holed, segmentStarts(holed, M15_MS), 14);
    expect(Number.isFinite(series[99])).toBe(true);
    expect(Number.isNaN(series[100])).toBe(true);
    expect(Number.isNaN(series[112])).toBe(true);
    expect(Number.isFinite(series[113])).toBe(true);
  });

  const starts = Array.from({ length: 120 }, () => 0);
  const flat = Array.from({ length: 120 }, () => 5);

  it('atrPercentile: porcentaje de las velas del último día con ATR % menor o igual al actual', () => {
    expect(atrPercentile(flat, starts, 119, 1)).toBe(100);
    const lower = flat.map((v, i) => (i === 119 ? 3 : v));
    expect(atrPercentile(lower, starts, 119, 1)).toBeCloseTo(100 / 96, 12);
  });

  it('atrPercentile: null si el tramo no tiene N días, cruza un hueco o tiene valores sin calcular', () => {
    expect(atrPercentile(flat, starts, 50, 1)).toBeNull();
    expect(atrPercentile(flat, starts.map((_, i) => (i >= 40 ? 40 : 0)), 119, 1)).toBeNull();
    expect(atrPercentile(flat.map((v, i) => (i === 30 ? NaN : v)), starts, 119, 1)).toBeNull();
  });
});

const plan: TrendPlan = {
  symbol: 'BTCUSDT',
  stopMode: 'swing',
  side: 'long',
  direction: 'alcista',
  decidedAt: Date.UTC(2024, 0, 5, 14, 0),
  entry: { type: 'market', referencePrice: 130 },
  stopPrice: 129.5,
  takeProfitPrice: 131,
  quantity: 2,
  notional: 260,
  leverage: 3,
  marginUsdt: 86.67,
  riskUsdt: 1,
  liquidationPrice: 90,
  maxLossUsdt: 1.1,
  stopPct: 0.5 / 130,
  takeProfitPct: 1 / 130,
  rewardRisk: 2,
  rsiPrev: 39,
  rsi: 41,
  atr: 0.4,
  swingIndexAgo: 7,
  hourly: { closedAt: Date.UTC(2024, 0, 5, 14, 0), close: 130, adx: 31, emaFast: 128, emaSlow: 125, regime: 'tendencia', direction: 'alcista' },
};

describe('atrVariantPrices', () => {
  it('largo: stop a 2 ATR hacia abajo y objetivo a 2R hacia arriba, redondeados hacia afuera', () => {
    expect(atrVariantPrices(plan, defaultTrendPullbackConfig, filters)).toEqual({ stopPrice: 129.2, takeProfitPrice: 131.6 });
  });

  it('corto: al revés', () => {
    const short: TrendPlan = { ...plan, side: 'short', direction: 'bajista' };
    expect(atrVariantPrices(short, defaultTrendPullbackConfig, filters)).toEqual({ stopPrice: 130.8, takeProfitPrice: 128.4 });
  });
});

describe('buildTrendContext', () => {
  const closed: DirectClosedPosition = {
    strategy: 'direct',
    symbol: 'BTCUSDT',
    side: 'long',
    openedAt: Date.UTC(2024, 0, 5, 14, 0), // 11:00 en Asunción: dentro de la franja
    closedAt: Date.UTC(2024, 0, 5, 14, 40),
    exitReason: 'take_profit',
    exitPrice: 131,
    riskUsdt: 1,
    grossPnlUsdt: 2,
    feesUsdt: 0.3,
    fundingUsdt: -0.02,
    netPnlUsdt: 1.68,
    filledOrders: 1,
    totalOrders: 1,
    cycles: 0,
    rMultiple: 1.68,
  };

  it('arma cada campo con lo que sabía la decisión', () => {
    const context = buildTrendContext({ plan, closed, config: defaultTrendPullbackConfig, filters, dailyTrend: 'alcista', fundingRateAtDecision: 0.0001, atr15mPercentile: 80 });
    expect(context.asuncion).toEqual({ date: '2024-01-05', time: '11:00', hour: 11, weekday: 'viernes' });
    expect(context.inSchedule).toBe(true);
    expect([context.adx1h, context.ema50, context.ema200]).toEqual([31, 128, 125]);
    expect(context.priceToEma200Pct).toBeCloseTo(5 / 125, 12);
    expect(context.emaSpreadPct).toBeCloseTo(3 / 125, 12);
    expect([context.dailyTrend, context.dailyTrendRelation]).toEqual(['alcista', 'a_favor']);
    expect([context.atr15m, context.atr15mPct, context.atr15mPercentile]).toEqual([0.4, 0.4 / 130, 80]);
    expect([context.rsi, context.rsiPrev]).toEqual([41, 39]);
    expect([context.fundingRateAtDecision, context.fundingUsdt]).toEqual([0.0001, -0.02]);
    expect([context.stopPct, context.takeProfitPct, context.rewardRisk, context.swingIndexAgo]).toEqual([plan.stopPct, plan.takeProfitPct, 2, 7]);
    expect([context.atrStopPrice, context.atrTakeProfitPrice]).toEqual([129.2, 131.6]);
    expect([context.barsToExit15m, context.durationMinutes]).toEqual([3, 40]);
  });

  it('la franja usa la hora del llenado: 09:00 entra y 23:00 no', () => {
    const at = (openedAt: number) =>
      buildTrendContext({ plan, closed: { ...closed, openedAt }, config: defaultTrendPullbackConfig, filters, dailyTrend: 'sin_datos', fundingRateAtDecision: 0, atr15mPercentile: null });
    expect(at(Date.UTC(2024, 0, 5, 12, 0)).inSchedule).toBe(true); // 09:00 en Asunción (UTC−3)
    expect(at(Date.UTC(2024, 0, 5, 11, 59)).inSchedule).toBe(false); // 08:59
    expect(at(Date.UTC(2024, 0, 6, 1, 59)).inSchedule).toBe(true); // 22:59
    expect(at(Date.UTC(2024, 0, 6, 2, 0)).inSchedule).toBe(false); // 23:00
  });
});
