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
  ])('rechaza %s', (_nombre, source, mensaje) => {
    expect(() => parseRiskConfig(source)).toThrow(mensaje);
  });
});
