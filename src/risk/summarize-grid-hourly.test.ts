// Prueba summarizeHourlyGridPlan (TB-44): el resumen que evalúa `risk/` para un plan del grid de 1h: estrategia 'grid', régimen lateral,
// ganancia esperada = take profit, comisiones (maker + taker) × nocional, funding con ceil(N × fracción) niveles, y que pase (o se
// rechace) en `evaluateSignal` por cost_to_profit y worst_case_loss.
import { describe, expect, it } from 'vitest';
import { defaultGridHourlyConfig, parseGridHourlyConfig, type GridHourlyConfig } from '../config/grid-hourly.js';
import { parseRiskConfig, type RiskConfig } from '../config/risk.js';
import type { SymbolFilters } from '../exchange/types.js';
import type { HourlyTrendReading } from '../regime/hourly.js';
import { planHourlyGrid } from '../strategies/grid-hourly/plan.js';
import type { HourlyGridBar, HourlyGridPlan } from '../strategies/grid-hourly/types.js';
import { evaluateSignal, type RiskState } from './rules.js';
import { summarizeHourlyGridPlan } from './summarize-grid-hourly.js';

const HOUR = 3_600_000;
const DECIDED_AT = Date.UTC(2025, 5, 10, 12, 0);
const risk: RiskConfig = defaultGridHourlyConfig.risk;

const BTC: SymbolFilters = {
  symbol: 'BTCUSDT',
  tickSize: 0.1,
  tickDecimals: 1,
  stepSize: 0.001,
  stepDecimals: 3,
  minQty: 0.001,
  minNotional: 100,
};

/** 24 velas de 1h seguidas, rango 100.000–102.000, cierre 101.000 en la última (cierra en DECIDED_AT). */
function bars(): HourlyGridBar[] {
  return Array.from({ length: 24 }, (_, i) => ({
    openTime: DECIDED_AT - (24 - i) * HOUR,
    low: i === 14 ? 100_000 : 100_500,
    high: i === 15 ? 102_000 : 101_500,
    close: 101_000,
  }));
}

const reading: HourlyTrendReading = {
  closedAt: DECIDED_AT,
  close: 101_000,
  adx: 15,
  emaFast: 101_000,
  emaSlow: 101_000,
  regime: 'grid',
  direction: 'ninguna',
};

/** Plan real (4 grillas de 500 entre 100.000 y 102.000, cantidad 0,001, nocional 403, capital 1.000). */
function realPlan(config: GridHourlyConfig = defaultGridHourlyConfig): HourlyGridPlan {
  const result = planHourlyGrid({ candles1h: bars(), hourly: reading, decidedAt: DECIDED_AT, capital: 1_000, filters: BTC }, config, risk);
  if (result.status !== 'plan') throw new Error(`se esperaba un plan y salió ${JSON.stringify(result)}`);
  return result.plan;
}

const context = { capital: 1_000, fundingRate: 0.0001 };

const freshState: RiskState = {
  openBots: 0,
  closedResults: [],
  stageStartCapital: 1_000,
  currentCapital: 1_000,
  // El riesgo intradía activa `maxDailyLossPct`: sin el capital a las 00:00 UTC la regla falla cerrado.
  dayStartCapital: 1_000,
  paused: false,
  now: DECIDED_AT,
};

describe('summarizeHourlyGridPlan: contenido del resumen', () => {
  it('marca la señal como grid lateral con el contexto recibido', () => {
    const summary = summarizeHourlyGridPlan(realPlan(), context, risk);
    expect(summary.strategy).toBe('grid');
    expect(summary.regime).toBe('lateral');
    expect(summary.capital).toBe(1_000);
    expect(summary.fundingRate).toBe(0.0001);
  });

  it('la ganancia esperada es el take profit del plan (+3% del capital del grid), no una vuelta en una grilla', () => {
    expect(summarizeHourlyGridPlan(realPlan(), context, risk).expectedProfitUsdt).toBeCloseTo(30, 9);
    expect(summarizeHourlyGridPlan(realPlan(parseGridHourlyConfig({ takeProfitPct: 0.05 })), context, risk).expectedProfitUsdt).toBeCloseTo(50, 9);
  });

  it('las comisiones son (maker + taker) × nocional: (0,0002 + 0,0005) × 403 = 0,2821', () => {
    expect(summarizeHourlyGridPlan(realPlan(), context, risk).feesUsdt).toBeCloseTo(0.2821, 9);
  });

  it('las comisiones siguen al taker del riesgo y al maker del plan', () => {
    const taker = parseRiskConfig({ takerFeeRate: 0.001 });
    // (0,0002 + 0,001) × 403 = 0,4836.
    expect(summarizeHourlyGridPlan(realPlan(), context, taker).feesUsdt).toBeCloseTo(0.4836, 9);
    // maker 0,001 en el plan: (0,001 + 0,0005) × 403 = 0,6045.
    expect(summarizeHourlyGridPlan(realPlan(parseGridHourlyConfig({ makerFeeRate: 0.001 })), context, risk).feesUsdt).toBeCloseTo(0.6045, 9);
  });

  it('el funding usa los ceil(N × fracción) niveles más caros de los niveles 1..N, por la cantidad', () => {
    // N = 4, fracción 0,5 → 2 niveles: 102000 + 101500 = 203500 × 0,001 = 203,5.
    expect(summarizeHourlyGridPlan(realPlan(), context, risk).fundingNotionalUsdt).toBeCloseTo(203.5, 9);
    // fracción 0,25 → ceil(1) = 1 nivel: 102,0. Fracción 0,26 → ceil(1,04) = 2: 203,5. Fracción 1 → 4 niveles: 405,0.
    expect(summarizeHourlyGridPlan(realPlan(), context, parseRiskConfig({ gridFundingSideFraction: 0.25 })).fundingNotionalUsdt).toBeCloseTo(102, 9);
    expect(summarizeHourlyGridPlan(realPlan(), context, parseRiskConfig({ gridFundingSideFraction: 0.26 })).fundingNotionalUsdt).toBeCloseTo(203.5, 9);
    expect(summarizeHourlyGridPlan(realPlan(), context, parseRiskConfig({ gridFundingSideFraction: 1 })).fundingNotionalUsdt).toBeCloseTo(405, 9);
  });

  it('el piso (nivel 0) nunca entra en el funding', () => {
    // Con fracción 1 se cuentan los 4 niveles de arriba (100500…102000), no los 5.
    const total = 0.001 * (100_500 + 101_000 + 101_500 + 102_000);
    expect(summarizeHourlyGridPlan(realPlan(), context, parseRiskConfig({ gridFundingSideFraction: 1 })).fundingNotionalUsdt).toBeCloseTo(total, 9);
  });

  it('no modifica los niveles del plan', () => {
    const p = realPlan();
    const before = [...p.levels];
    summarizeHourlyGridPlan(p, context, risk);
    expect([...p.levels]).toEqual(before);
  });

  it('la pérdida máxima sale del plan (15 + 0,001 × 403 = 15,403) sin recalcularse', () => {
    expect(summarizeHourlyGridPlan(realPlan(), context, risk).maxLossUsdt).toBeCloseTo(15.403, 9);
    expect(summarizeHourlyGridPlan({ ...realPlan(), maxLossUsdt: 21.5 }, context, risk).maxLossUsdt).toBe(21.5);
  });

  it('hasStop es true con un stop negativo y false con cero o positivo', () => {
    expect(summarizeHourlyGridPlan(realPlan(), context, risk).hasStop).toBe(true);
    expect(summarizeHourlyGridPlan({ ...realPlan(), stopLossUsdt: 0 }, context, risk).hasStop).toBe(false);
    expect(summarizeHourlyGridPlan({ ...realPlan(), stopLossUsdt: 5 }, context, risk).hasStop).toBe(false);
  });

  it('no lleva rewardRisk (la relación la fija la configuración)', () => {
    expect('rewardRisk' in summarizeHourlyGridPlan(realPlan(), context, risk)).toBe(false);
  });
});

describe('summarizeHourlyGridPlan: pasa por evaluateSignal', () => {
  it('un plan normal pasa', () => {
    // Costos 0,2821 + funding 0,0001 × 3 × 203,5 = 0,06105 → 0,34315 ≤ 20% de 30 = 6; pérdida 15,403 ≤ 5% de 1.000 = 50.
    expect(evaluateSignal(summarizeHourlyGridPlan(realPlan(), context, risk), freshState, risk)).toEqual({ ok: true });
  });

  it('worst_case_loss: con un stop de 5% la pérdida del peor caso (50,403) supera el 5% del capital', () => {
    const plan = realPlan(parseGridHourlyConfig({ stopLossPct: 0.05 }));
    const decision = evaluateSignal(summarizeHourlyGridPlan(plan, context, risk), freshState, risk);
    expect(decision).toMatchObject({ ok: false, code: 'worst_case_loss' });
  });

  it('worst_case_loss: con un stop de 4% (40,403) todavía pasa', () => {
    const plan = realPlan(parseGridHourlyConfig({ stopLossPct: 0.04 }));
    expect(evaluateSignal(summarizeHourlyGridPlan(plan, context, risk), freshState, risk)).toEqual({ ok: true });
  });

  it('cost_to_profit: con un objetivo de 0,15% (1,5 USDT) los costos de 0,343 superan el 20% de la ganancia (0,3)', () => {
    const plan = realPlan(parseGridHourlyConfig({ takeProfitPct: 0.0015 }));
    const decision = evaluateSignal(summarizeHourlyGridPlan(plan, context, risk), freshState, risk);
    expect(decision).toMatchObject({ ok: false, code: 'cost_to_profit' });
  });

  it('cost_to_profit: con un objetivo de 0,2% (2 USDT, tope 0,4) pasa', () => {
    const plan = realPlan(parseGridHourlyConfig({ takeProfitPct: 0.002 }));
    expect(evaluateSignal(summarizeHourlyGridPlan(plan, context, risk), freshState, risk)).toEqual({ ok: true });
  });

  it('cost_to_profit por funding: con tasa 0,01 el funding (6,105) más comisiones (0,2821) supera 6; con 0,009 no', () => {
    const summaryHigh = summarizeHourlyGridPlan(realPlan(), { capital: 1_000, fundingRate: 0.01 }, risk);
    expect(evaluateSignal(summaryHigh, freshState, risk)).toMatchObject({ ok: false, code: 'cost_to_profit' });
    // 0,009 × 3 × 203,5 = 5,4945; + 0,2821 = 5,7766 ≤ 6.
    const summaryOk = summarizeHourlyGridPlan(realPlan(), { capital: 1_000, fundingRate: 0.009 }, risk);
    expect(evaluateSignal(summaryOk, freshState, risk)).toEqual({ ok: true });
  });

  it('un funding negativo cuenta en valor absoluto', () => {
    const summary = summarizeHourlyGridPlan(realPlan(), { capital: 1_000, fundingRate: -0.01 }, risk);
    expect(evaluateSignal(summary, freshState, risk)).toMatchObject({ ok: false, code: 'cost_to_profit' });
  });

  it('un plan con stop en cero se rechaza con no_stop', () => {
    const summary = summarizeHourlyGridPlan({ ...realPlan(), stopLossUsdt: 0 }, context, risk);
    expect(evaluateSignal(summary, freshState, risk)).toMatchObject({ ok: false, code: 'no_stop' });
  });
});
