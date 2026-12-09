// Prueba parseRiskConfig y defaultRiskConfig (configuración de riesgo, TB-11): valores por defecto, claves desconocidas y rangos.
import { describe, expect, it } from 'vitest';
import { defaultRiskConfig, parseRiskConfig } from './risk.js';

describe('parseRiskConfig', () => {
  it('devuelve los valores por defecto sin entrada', () => {
    expect(parseRiskConfig()).toEqual({
      riskPerTrade: 0.02,
      maxLeverage: 5,
      takerFeeRate: 0.0005,
      maintenanceMarginRate: 0.01,
      minLiqToStopRatio: 2,
      slippageRate: 0.0005,
      minRewardRisk: 2,
      maxWorstCaseLossPct: 0.05,
      maxOpenPositions: 1,
      maxConsecutiveLossesPerDay: 2,
      stageDrawdownPause: 0.3,
      maxCostToProfitRatio: 0.2,
      gridFundingSideFraction: 0.5,
      fundingPeriodsEstimate: 3,
    });
    expect(parseRiskConfig({})).toEqual(defaultRiskConfig);
  });

  it('respeta un valor y completa el resto con los por defecto', () => {
    expect(parseRiskConfig({ maxLeverage: 3 })).toEqual({ ...defaultRiskConfig, maxLeverage: 3 });
  });

  it('acepta los bordes válidos: riskPerTrade 0.05, maxLeverage 5 (y 1), minLiqToStopRatio 2 y mmr 0.5', () => {
    expect(
      parseRiskConfig({ riskPerTrade: 0.05, maxLeverage: 5, minLiqToStopRatio: 2, maintenanceMarginRate: 0.5 }),
    ).toMatchObject({ riskPerTrade: 0.05, maxLeverage: 5, minLiqToStopRatio: 2, maintenanceMarginRate: 0.5 });
    expect(parseRiskConfig({ maxLeverage: 1 }).maxLeverage).toBe(1);
  });

  it('acepta los bordes válidos de TB-12: minRewardRisk 1, maxWorstCaseLossPct 0.05, stageDrawdownPause 0.3, slippageRate 0 y 0.01', () => {
    expect(
      parseRiskConfig({ minRewardRisk: 1, maxWorstCaseLossPct: 0.05, stageDrawdownPause: 0.3, slippageRate: 0 }),
    ).toMatchObject({ minRewardRisk: 1, maxWorstCaseLossPct: 0.05, stageDrawdownPause: 0.3, slippageRate: 0 });
    expect(parseRiskConfig({ slippageRate: 0.01 }).slippageRate).toBe(0.01);
  });

  it('acepta gridFundingSideFraction 1 (el máximo) y 0.25', () => {
    expect(parseRiskConfig({ gridFundingSideFraction: 1 }).gridFundingSideFraction).toBe(1);
    expect(parseRiskConfig({ gridFundingSideFraction: 0.25 }).gridFundingSideFraction).toBe(0.25);
  });

  it('rechaza una clave desconocida nombrándola', () => {
    expect(() => parseRiskConfig({ riskPerTrad: 0.02 })).toThrow(/riskPerTrad/);
  });

  it.each([
    ['riskPerTrade 0', { riskPerTrade: 0 }, /riskPerTrade/],
    ['riskPerTrade negativo', { riskPerTrade: -0.1 }, /riskPerTrade/],
    ['riskPerTrade mayor que 1', { riskPerTrade: 1.5 }, /riskPerTrade/],
    ['riskPerTrade 1 (sobre el tope de 5%)', { riskPerTrade: 1 }, /riskPerTrade/],
    ['riskPerTrade 0.051 (sobre el tope de 5%)', { riskPerTrade: 0.051 }, /riskPerTrade/],
    ['maxLeverage 6 (sobre el tope de 5x)', { maxLeverage: 6 }, /maxLeverage/],
    ['maxLeverage 125', { maxLeverage: 125 }, /maxLeverage/],
    ['minLiqToStopRatio 1.9 (bajo el tope de 2)', { minLiqToStopRatio: 1.9 }, /minLiqToStopRatio/],
    ['maxLeverage no entero', { maxLeverage: 2.5 }, /maxLeverage/],
    ['maxLeverage 0', { maxLeverage: 0 }, /maxLeverage/],
    ['maxLeverage texto', { maxLeverage: '5' }, /maxLeverage/],
    ['mmr mayor que 0.5', { maintenanceMarginRate: 0.51 }, /maintenanceMarginRate/],
    ['mmr negativo', { maintenanceMarginRate: -0.01 }, /maintenanceMarginRate/],
    ['fee negativa', { takerFeeRate: -0.001 }, /takerFeeRate/],
    ['minLiqToStopRatio 0', { minLiqToStopRatio: 0 }, /minLiqToStopRatio/],
    ['riskPerTrade NaN', { riskPerTrade: Number.NaN }, /riskPerTrade/],
    ['minRewardRisk 0.99 (bajo el tope de 1)', { minRewardRisk: 0.99 }, /minRewardRisk/],
    ['minRewardRisk 0', { minRewardRisk: 0 }, /minRewardRisk/],
    ['maxWorstCaseLossPct 0.0501 (sobre el tope de 5%)', { maxWorstCaseLossPct: 0.0501 }, /maxWorstCaseLossPct/],
    ['maxWorstCaseLossPct 0', { maxWorstCaseLossPct: 0 }, /maxWorstCaseLossPct/],
    ['stageDrawdownPause 0.31 (sobre el tope de 30%)', { stageDrawdownPause: 0.31 }, /stageDrawdownPause/],
    ['stageDrawdownPause 0', { stageDrawdownPause: 0 }, /stageDrawdownPause/],
    ['slippageRate negativo', { slippageRate: -0.0001 }, /slippageRate/],
    ['slippageRate 0.011 (sobre el máximo de 1%)', { slippageRate: 0.011 }, /slippageRate/],
    ['makerFeeRate ya no es parte de la configuración de riesgo', { makerFeeRate: 0.0002 }, /makerFeeRate/],
    ['gridFundingSideFraction 0', { gridFundingSideFraction: 0 }, /gridFundingSideFraction/],
    ['gridFundingSideFraction negativa', { gridFundingSideFraction: -0.5 }, /gridFundingSideFraction/],
    ['gridFundingSideFraction 1.01 (sobre el máximo de 1)', { gridFundingSideFraction: 1.01 }, /gridFundingSideFraction/],
    ['maxCostToProfitRatio 1.1', { maxCostToProfitRatio: 1.1 }, /maxCostToProfitRatio/],
    ['maxOpenPositions 0', { maxOpenPositions: 0 }, /maxOpenPositions/],
    ['maxOpenPositions 2 (sobre el tope de 1)', { maxOpenPositions: 2 }, /maxOpenPositions/],
    ['maxOpenPositions no entero', { maxOpenPositions: 1.5 }, /maxOpenPositions/],
    ['maxOpenBotsBelowThreshold ya no existe', { maxOpenBotsBelowThreshold: 1 }, /maxOpenBotsBelowThreshold/],
    ['maxConsecutiveLossesPerDay 1.5', { maxConsecutiveLossesPerDay: 1.5 }, /maxConsecutiveLossesPerDay/],
    ['openBotsCapitalThreshold ya no existe', { openBotsCapitalThreshold: 50 }, /openBotsCapitalThreshold/],
    ['fundingPeriodsEstimate 0', { fundingPeriodsEstimate: 0 }, /fundingPeriodsEstimate/],
  ])('rechaza %s', (_nombre, source, mensaje) => {
    expect(() => parseRiskConfig(source)).toThrow(mensaje);
  });
});
