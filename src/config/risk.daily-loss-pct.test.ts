// Prueba `maxDailyLossPct` de la configuración de riesgo (TB-43): opcional y sin valor por defecto, rango válido (0, 0.05]
// y que `defaultRiskConfig` y su JSON no cambiaron (el hash de configuración del papel depende de ese JSON).
import { describe, expect, it } from 'vitest';
import { defaultRiskConfig, parseRiskConfig } from './risk.js';

/** El JSON por defecto, escrito a mano: si cambia (clave nueva, valor o orden), el hash del papel cambia. */
const DEFAULT_RISK_JSON =
  '{"riskPerTrade":0.02,"maxLeverage":5,"takerFeeRate":0.0005,"maintenanceMarginRate":0.01,"minLiqToStopRatio":2,' +
  '"slippageRate":0.0005,"minRewardRisk":2,"maxWorstCaseLossPct":0.05,"maxOpenPositions":1,"maxConsecutiveLossesPerDay":2,' +
  '"stageDrawdownPause":0.3,"maxCostToProfitRatio":0.2,"gridFundingSideFraction":0.5,"fundingPeriodsEstimate":3}';

describe('maxDailyLossPct: sin valor por defecto', () => {
  it('defaultRiskConfig no trae la clave y su JSON es exactamente el de antes de TB-43', () => {
    expect('maxDailyLossPct' in defaultRiskConfig).toBe(false);
    expect(JSON.stringify(defaultRiskConfig)).toBe(DEFAULT_RISK_JSON);
  });

  it('parseRiskConfig sin entrada ni con {} agrega la clave, ni siquiera como undefined', () => {
    expect(JSON.stringify(parseRiskConfig())).toBe(DEFAULT_RISK_JSON);
    expect('maxDailyLossPct' in parseRiskConfig({})).toBe(false);
    expect(parseRiskConfig({ maxLeverage: 3 }).maxDailyLossPct).toBeUndefined();
  });
});

describe('maxDailyLossPct: rango', () => {
  it('acepta 0.03, el tope 0.05 y un valor mínimo positivo', () => {
    expect(parseRiskConfig({ maxDailyLossPct: 0.03 }).maxDailyLossPct).toBe(0.03);
    expect(parseRiskConfig({ maxDailyLossPct: 0.05 }).maxDailyLossPct).toBe(0.05);
    expect(parseRiskConfig({ maxDailyLossPct: 0.0001 }).maxDailyLossPct).toBe(0.0001);
  });

  it('con 0.03 el resto de la configuración queda con los valores por defecto', () => {
    expect(parseRiskConfig({ maxDailyLossPct: 0.03 })).toEqual({ ...defaultRiskConfig, maxDailyLossPct: 0.03 });
  });

  it.each([
    ['0', 0],
    ['negativo', -0.01],
    ['0.051 (sobre el tope de 5%)', 0.051],
    ['1', 1],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['texto', '0.03'],
    ['null', null],
  ])('rechaza %s', (_nombre, value) => {
    expect(() => parseRiskConfig({ maxDailyLossPct: value })).toThrow(/maxDailyLossPct/);
  });
});
