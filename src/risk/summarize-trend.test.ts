// Prueba summarizeTrendPlan (TB-43): el resumen que evalúa `risk/` para un plan de la tendencia de 1h: estrategia 'single', régimen
// según la dirección, comisiones taker en la entrada y en el objetivo, ganancia esperada, funding sobre el notional, R:R y pérdida máxima.
import { describe, expect, it } from 'vitest';
import { defaultRiskConfig, parseRiskConfig } from '../config/risk.js';
import type { TrendPlan } from '../strategies/trend-pullback/types.js';
import { summarizeTrendPlan } from './summarize-trend.js';

function plan(overrides: Partial<TrendPlan> = {}): TrendPlan {
  return {
    symbol: 'BTCUSDT',
    stopMode: 'atr',
    side: 'long',
    direction: 'alcista',
    decidedAt: Date.UTC(2025, 5, 10, 12, 0),
    entry: { type: 'market', referencePrice: 270_001 },
    stopPrice: 269_596,
    takeProfitPrice: 270_811,
    quantity: 0.148,
    notional: 39_960.148,
    leverage: 4,
    marginUsdt: 9_990.037,
    riskUsdt: 99.87018,
    liquidationPrice: 204_547,
    maxLossUsdt: 139.80036,
    stopPct: 405 / 270_001,
    takeProfitPct: 810 / 270_001,
    rewardRisk: 2,
    rsiPrev: 25,
    rsi: 40,
    atr: 202.25,
    swingIndexAgo: null,
    hourly: {
      closedAt: Date.UTC(2025, 5, 10, 12, 0),
      close: 270_000,
      adx: 30,
      emaFast: 269_000,
      emaSlow: 268_000,
      regime: 'tendencia',
      direction: 'alcista',
    },
    ...overrides,
  };
}

const context = { capital: 10_000, fundingRate: 0.0001 };

describe('summarizeTrendPlan', () => {
  it('marca la señal como operación directa (single) con el contexto recibido', () => {
    const summary = summarizeTrendPlan(plan(), context, defaultRiskConfig);
    expect(summary.strategy).toBe('single');
    expect(summary.capital).toBe(10_000);
    expect(summary.fundingRate).toBe(0.0001);
  });

  it('largo: ganancia esperada = cantidad × distancia al objetivo', () => {
    // 0,148 × (270811 − 270001) = 0,148 × 810 = 119,88.
    expect(summarizeTrendPlan(plan(), context, defaultRiskConfig).expectedProfitUsdt).toBeCloseTo(119.88, 6);
  });

  it('comisiones taker en la entrada y en el objetivo', () => {
    // 0,148 × (270001 + 270811) × 0,0005 = 0,148 × 270,406 = 40,020088.
    expect(summarizeTrendPlan(plan(), context, defaultRiskConfig).feesUsdt).toBeCloseTo(40.020088, 5);
  });

  it('las comisiones usan el takerFeeRate configurado', () => {
    // takerFeeRate 0,001: el doble, 80,040176; con 0: cero.
    expect(summarizeTrendPlan(plan(), context, parseRiskConfig({ takerFeeRate: 0.001 })).feesUsdt).toBeCloseTo(80.040176, 5);
    expect(summarizeTrendPlan(plan(), context, parseRiskConfig({ takerFeeRate: 0 })).feesUsdt).toBe(0);
  });

  it('el funding se calcula sobre el notional completo de la posición', () => {
    expect(summarizeTrendPlan(plan(), context, defaultRiskConfig).fundingNotionalUsdt).toBe(39_960.148);
  });

  it('el R:R y la pérdida máxima salen del plan sin recalcularse', () => {
    const summary = summarizeTrendPlan(plan({ rewardRisk: 2.01, maxLossUsdt: 150.5 }), context, defaultRiskConfig);
    if (summary.strategy !== 'single') throw new Error('se esperaba una operación directa');
    expect(summary.rewardRisk).toBe(2.01);
    expect(summary.maxLossUsdt).toBe(150.5);
  });

  it('un plan alcista da régimen tendencia_alcista y uno bajista, tendencia_bajista', () => {
    expect(summarizeTrendPlan(plan({ direction: 'alcista' }), context, defaultRiskConfig).regime).toBe('tendencia_alcista');
    expect(summarizeTrendPlan(plan({ direction: 'bajista' }), context, defaultRiskConfig).regime).toBe('tendencia_bajista');
  });

  it('corto: la ganancia esperada y las comisiones usan la distancia absoluta al objetivo', () => {
    // Cierre 269999, objetivo 269191: 0,148 × 808 = 119,584; comisiones 0,148 × (269999 + 269191) × 0,0005 = 39,90006.
    const short = plan({
      side: 'short',
      direction: 'bajista',
      entry: { type: 'market', referencePrice: 269_999 },
      stopPrice: 270_403,
      takeProfitPrice: 269_191,
    });
    const summary = summarizeTrendPlan(short, context, defaultRiskConfig);
    expect(summary.expectedProfitUsdt).toBeCloseTo(119.584, 6);
    expect(summary.feesUsdt).toBeCloseTo(39.90006, 5);
    expect(summary.regime).toBe('tendencia_bajista');
  });

  it('hasStop es true con un stop positivo y false con cero, negativo o NaN', () => {
    expect(summarizeTrendPlan(plan(), context, defaultRiskConfig).hasStop).toBe(true);
    expect(summarizeTrendPlan(plan({ stopPrice: 0 }), context, defaultRiskConfig).hasStop).toBe(false);
    expect(summarizeTrendPlan(plan({ stopPrice: -1 }), context, defaultRiskConfig).hasStop).toBe(false);
    expect(summarizeTrendPlan(plan({ stopPrice: Number.NaN }), context, defaultRiskConfig).hasStop).toBe(false);
  });
});
