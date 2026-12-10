// Prueba summarizeBreakoutPlan (TB-33): resumen `single` de una operación directa, comisiones taker + maker, funding sobre
// el notional, y que evaluateSignal rechace por `reward_risk` si el R:R del plan baja de 2.
import { describe, expect, it } from 'vitest';
import { defaultRiskConfig } from '../config/risk.js';
import type { BreakoutPlan } from '../strategies/breakout/types.js';
import { evaluateSignal, type RiskState } from './rules.js';
import { summarizeBreakoutPlan } from './summarize-breakout.js';

const MAKER = 0.0002;
const NOW = Date.UTC(2024, 5, 1, 12);

/** Largo de SOL del diseño: 0,24 a 101,5, stop 97,5 y TP 109,5. */
const plan: BreakoutPlan = {
  symbol: 'SOLUSDT',
  timeframe: '4h',
  side: 'long',
  dailyTrend: 'alcista',
  decidedAt: NOW,
  entry: { type: 'limit', price: 101.5, validUntil: NOW + 14_400_000 },
  stopPrice: 97.5,
  takeProfitPrice: 109.5,
  quantity: 0.24,
  notional: 24.36,
  leverage: 1,
  marginUsdt: 24.36,
  riskUsdt: 0.99,
  liquidationPrice: 1,
  maxLossUsdt: 0.99 + 0.24 * 97.5 * 0.0005,
  stopPct: 4 / 101.5,
  takeProfitPct: 8 / 101.5,
  rewardRisk: 2,
  atr: 2,
  channelHigh: 101,
  channelLow: 99,
};

const context = { capital: 50, fundingRate: 0.0001 };

const state: RiskState = {
  openBots: 0,
  closedResults: [],
  stageStartCapital: 50,
  currentCapital: 50,
  paused: false,
  now: NOW,
};

describe('summarizeBreakoutPlan', () => {
  it('arma un resumen single con el R:R y la pérdida máxima del plan', () => {
    const summary = summarizeBreakoutPlan(plan, context, defaultRiskConfig, MAKER);
    expect(summary).toMatchObject({
      strategy: 'single',
      capital: 50,
      regime: 'tendencia_alcista',
      fundingRate: 0.0001,
      hasStop: true,
      rewardRisk: 2,
      maxLossUsdt: plan.maxLossUsdt,
    });
  });

  it('ganancia = cantidad × distancia al TP; comisiones = taker en la entrada + maker en el TP', () => {
    const summary = summarizeBreakoutPlan(plan, context, defaultRiskConfig, MAKER);
    expect(summary.expectedProfitUsdt).toBeCloseTo(0.24 * 8, 9);
    expect(summary.feesUsdt).toBeCloseTo(0.24 * (101.5 * defaultRiskConfig.takerFeeRate + 109.5 * MAKER), 9);
  });

  it('el funding se estima sobre el notional de la posición', () => {
    expect(summarizeBreakoutPlan(plan, context, defaultRiskConfig, MAKER).fundingNotionalUsdt).toBe(24.36);
  });

  it('el corto usa la distancia absoluta al TP', () => {
    const short: BreakoutPlan = { ...plan, side: 'short', entry: { ...plan.entry, price: 98.5 }, stopPrice: 102.5, takeProfitPrice: 90.5 };
    expect(summarizeBreakoutPlan(short, context, defaultRiskConfig, MAKER).expectedProfitUsdt).toBeCloseTo(0.24 * 8, 9);
  });

  it('hasStop es false si el stop no es un precio válido', () => {
    expect(summarizeBreakoutPlan({ ...plan, stopPrice: 0 }, context, defaultRiskConfig, MAKER)).toMatchObject({ hasStop: false });
    expect(summarizeBreakoutPlan({ ...plan, stopPrice: Number.NaN }, context, defaultRiskConfig, MAKER)).toMatchObject({ hasStop: false });
  });

  it('el plan de referencia pasa evaluateSignal (costos ~1% de la ganancia)', () => {
    const summary = summarizeBreakoutPlan(plan, context, defaultRiskConfig, MAKER);
    expect(evaluateSignal(summary, state, defaultRiskConfig)).toEqual({ ok: true });
  });

  it('rechaza con reward_risk si el R:R del plan baja de 2', () => {
    const summary = summarizeBreakoutPlan({ ...plan, rewardRisk: 1.9 }, context, defaultRiskConfig, MAKER);
    expect(evaluateSignal(summary, state, defaultRiskConfig)).toMatchObject({ ok: false, code: 'reward_risk' });
  });

  it('rechaza con max_open_bots si ya hay una operación abierta o una orden puesta', () => {
    const summary = summarizeBreakoutPlan(plan, context, defaultRiskConfig, MAKER);
    expect(evaluateSignal(summary, { ...state, openBots: 1 }, defaultRiskConfig)).toMatchObject({ ok: false, code: 'max_open_bots' });
  });

  it('el régimen sale de plan.dailyTrend: un contexto con régimen dudoso no cambia nada', () => {
    const doubtful = { ...context, regime: 'dudoso' };
    const long = summarizeBreakoutPlan(plan, doubtful, defaultRiskConfig, MAKER);
    expect(long.regime).toBe('tendencia_alcista');
    expect(evaluateSignal(long, state, defaultRiskConfig)).toEqual({ ok: true });
    const short = summarizeBreakoutPlan({ ...plan, dailyTrend: 'bajista' }, doubtful, defaultRiskConfig, MAKER);
    expect(short.regime).toBe('tendencia_bajista');
  });
});
