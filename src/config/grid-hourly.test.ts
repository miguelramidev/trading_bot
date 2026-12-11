// Prueba la configuración del grid de 1h (TB-44): valores por defecto, rangeCandles solo 24 o 48, los dos refinamientos
// (ancho mínimo < máximo y minGrids <= maxGrids), topes, claves desconocidas, y el riesgo propio intradía con sus topes duros.
import { describe, expect, it } from 'vitest';
import { defaultGridHourlyConfig, gridHourlyConfigSchema, parseGridHourlyConfig } from './grid-hourly.js';
import { intradayRiskOverrides } from './intraday.js';
import { defaultRiskConfig, parseRiskConfig } from './risk.js';

describe('configuración del grid de 1h: valores por defecto', () => {
  it('trae los valores acordados en el diseño', () => {
    const c = defaultGridHourlyConfig;
    expect(c.rangeCandles).toBe(24);
    expect(c.minRangeWidth).toBe(0.015);
    expect(c.maxRangeWidth).toBe(0.06);
    expect(c.capitalFraction).toBe(1);
    expect(c.stopLossPct).toBe(0.015);
    expect(c.takeProfitPct).toBe(0.03);
    expect(c.minGridSpacing).toBe(0.004);
    expect(c.maxGrids).toBe(50);
    expect(c.minGrids).toBe(4);
    expect(c.minProfitToFeeRatio).toBe(2);
    expect(c.makerFeeRate).toBe(0.0002);
    expect(c.atrPeriod).toBe(14);
    expect(c.initialCapital).toBe(100);
    expect(c.minProfitFactor).toBe(1.3);
    expect(c.schedule).toEqual({ timeZone: 'America/Asuncion', fromHour: 9, toHour: 23 });
  });

  it('parseGridHourlyConfig() sin argumentos da los mismos valores', () => {
    expect(parseGridHourlyConfig()).toEqual(defaultGridHourlyConfig);
    expect(parseGridHourlyConfig({})).toEqual(defaultGridHourlyConfig);
  });

  it('un valor pasado manda y el resto queda por defecto', () => {
    const c = parseGridHourlyConfig({ rangeCandles: 48, maxGrids: 20 });
    expect(c.rangeCandles).toBe(48);
    expect(c.maxGrids).toBe(20);
    expect(c.minGrids).toBe(4);
    expect(c.takeProfitPct).toBe(0.03);
  });
});

describe('configuración del grid de 1h: rangeCandles', () => {
  it.each([24, 48])('acepta %s', (value) => {
    expect(parseGridHourlyConfig({ rangeCandles: value }).rangeCandles).toBe(value);
  });

  it.each([0, 1, 12, 23, 25, 36, 47, 49, 72, -24, 24.5, Number.NaN, '24', null])('rechaza rangeCandles = %s', (value) => {
    expect(() => parseGridHourlyConfig({ rangeCandles: value })).toThrow(/rangeCandles/);
  });
});

describe('configuración del grid de 1h: refinamientos', () => {
  it('el ancho mínimo tiene que ser menor que el máximo (la igualdad se rechaza)', () => {
    expect(() => parseGridHourlyConfig({ minRangeWidth: 0.06 })).toThrow(/minRangeWidth/);
    expect(() => parseGridHourlyConfig({ minRangeWidth: 0.07 })).toThrow(/minRangeWidth/);
    expect(() => parseGridHourlyConfig({ maxRangeWidth: 0.015 })).toThrow(/minRangeWidth/);
    expect(parseGridHourlyConfig({ minRangeWidth: 0.0599 }).minRangeWidth).toBe(0.0599);
    expect(parseGridHourlyConfig({ minRangeWidth: 0.02, maxRangeWidth: 0.03 }).maxRangeWidth).toBe(0.03);
  });

  it('minGrids no puede ser mayor que maxGrids (la igualdad se acepta)', () => {
    expect(() => parseGridHourlyConfig({ minGrids: 10, maxGrids: 9 })).toThrow(/minGrids/);
    expect(() => parseGridHourlyConfig({ maxGrids: 3 })).toThrow(/minGrids/); // minGrids por defecto: 4
    const equal = parseGridHourlyConfig({ minGrids: 6, maxGrids: 6 });
    expect([equal.minGrids, equal.maxGrids]).toEqual([6, 6]);
  });
});

describe('configuración del grid de 1h: límites y tipos', () => {
  it('capitalFraction tiene tope 1', () => {
    expect(parseGridHourlyConfig({ capitalFraction: 1 }).capitalFraction).toBe(1);
    expect(parseGridHourlyConfig({ capitalFraction: 0.5 }).capitalFraction).toBe(0.5);
    expect(() => parseGridHourlyConfig({ capitalFraction: 1.0001 })).toThrow(/capitalFraction/);
    expect(() => parseGridHourlyConfig({ capitalFraction: 0 })).toThrow(/capitalFraction/);
    expect(() => parseGridHourlyConfig({ capitalFraction: -0.5 })).toThrow(/capitalFraction/);
  });

  it('minGridSpacing tiene tope 0.1', () => {
    expect(parseGridHourlyConfig({ minGridSpacing: 0.1 }).minGridSpacing).toBe(0.1);
    expect(() => parseGridHourlyConfig({ minGridSpacing: 0.11 })).toThrow(/minGridSpacing/);
  });

  it('minGrids no baja de 2 y maxGrids es entero positivo', () => {
    expect(parseGridHourlyConfig({ minGrids: 2 }).minGrids).toBe(2);
    expect(() => parseGridHourlyConfig({ minGrids: 1 })).toThrow(/minGrids/);
    expect(() => parseGridHourlyConfig({ maxGrids: 0 })).toThrow(/maxGrids/);
    expect(() => parseGridHourlyConfig({ maxGrids: 10.5 })).toThrow(/maxGrids/);
  });

  it('makerFeeRate acepta 0 y tiene tope 0.01', () => {
    expect(parseGridHourlyConfig({ makerFeeRate: 0 }).makerFeeRate).toBe(0);
    expect(parseGridHourlyConfig({ makerFeeRate: 0.01 }).makerFeeRate).toBe(0.01);
    expect(() => parseGridHourlyConfig({ makerFeeRate: 0.011 })).toThrow(/makerFeeRate/);
    expect(() => parseGridHourlyConfig({ makerFeeRate: -0.0001 })).toThrow(/makerFeeRate/);
  });

  it.each([
    ['minRangeWidth', 0],
    ['maxRangeWidth', -1],
    ['stopLossPct', 0],
    ['stopLossPct', Number.NaN],
    ['takeProfitPct', -0.03],
    ['takeProfitPct', '0.03'],
    ['minProfitToFeeRatio', 0],
    ['atrPeriod', 0],
    ['atrPeriod', 14.5],
    ['initialCapital', 0],
    ['initialCapital', -100],
    ['initialCapital', Number.POSITIVE_INFINITY],
    ['minProfitFactor', 0],
    ['maxGrids', null],
  ])('rechaza %s = %s', (key, value) => {
    expect(gridHourlyConfigSchema.safeParse({ [key]: value }).success).toBe(false);
  });

  it('un valor inválido lista el parámetro en el mensaje', () => {
    expect(() => parseGridHourlyConfig({ capitalFraction: 2, rangeCandles: 12 })).toThrow(
      /Configuración del grid de 1h inválida[\s\S]*capitalFraction[\s\S]*rangeCandles|Configuración del grid de 1h inválida[\s\S]*rangeCandles[\s\S]*capitalFraction/,
    );
  });
});

describe('configuración del grid de 1h: claves desconocidas y franja', () => {
  it('rechaza claves desconocidas en la raíz, en el riesgo y en la franja', () => {
    expect(gridHourlyConfigSchema.safeParse({ extra: 1 }).success).toBe(false);
    expect(gridHourlyConfigSchema.safeParse({ risk: { extra: 1 } }).success).toBe(false);
    expect(gridHourlyConfigSchema.safeParse({ schedule: { extra: 1 } }).success).toBe(false);
  });

  it('una clave con otro nombre (por ejemplo la del Grid de 4h) no se ignora en silencio', () => {
    expect(() => parseGridHourlyConfig({ rangeWindow: 24 })).toThrow(/Configuración del grid de 1h inválida/);
  });

  it('la franja exige fromHour < toHour', () => {
    expect(() => parseGridHourlyConfig({ schedule: { fromHour: 23, toHour: 23 } })).toThrow(/fromHour/);
    expect(parseGridHourlyConfig({ schedule: { fromHour: 0, toHour: 24 } }).schedule).toEqual({
      timeZone: 'America/Asuncion',
      fromHour: 0,
      toHour: 24,
    });
  });
});

describe('configuración del grid de 1h: riesgo propio', () => {
  it('el riesgo por defecto es intradayRiskOverrides sobre defaultRiskConfig, pasado por parseRiskConfig', () => {
    expect(defaultGridHourlyConfig.risk).toEqual(parseRiskConfig({ ...defaultRiskConfig, ...intradayRiskOverrides }));
  });

  it('el riesgo por defecto trae los 4 valores propios y el resto de defaultRiskConfig', () => {
    const risk = defaultGridHourlyConfig.risk;
    expect(risk.riskPerTrade).toBe(0.01);
    expect(risk.maxConsecutiveLossesPerDay).toBe(3);
    expect(risk.maxDailyLossPct).toBe(0.03);
    expect(risk.maxLeverage).toBe(5);
    expect(risk.takerFeeRate).toBe(0.0005);
    expect(risk.slippageRate).toBe(0.0005);
    expect(risk.maxWorstCaseLossPct).toBe(0.05);
    expect(risk.maxCostToProfitRatio).toBe(0.2);
    expect(risk.gridFundingSideFraction).toBe(0.5);
  });

  it('un riesgo parcial conserva los valores propios que no se pasaron', () => {
    const risk = parseGridHourlyConfig({ risk: { takerFeeRate: 0.0004 } }).risk;
    expect(risk.takerFeeRate).toBe(0.0004);
    expect(risk.riskPerTrade).toBe(0.01);
    expect(risk.maxConsecutiveLossesPerDay).toBe(3);
    expect(risk.maxDailyLossPct).toBe(0.03);
    expect(risk.maxLeverage).toBe(5);
  });

  it('un valor de riesgo pasado manda sobre el propio', () => {
    const risk = parseGridHourlyConfig({ risk: { riskPerTrade: 0.02, maxLeverage: 3 } }).risk;
    expect(risk.riskPerTrade).toBe(0.02);
    expect(risk.maxLeverage).toBe(3);
    expect(risk.maxDailyLossPct).toBe(0.03);
  });

  it.each([
    ['maxLeverage', 6],
    ['riskPerTrade', 0.06],
    ['maxDailyLossPct', 0.06],
    ['maxWorstCaseLossPct', 0.06],
    ['maxOpenPositions', 2],
    ['minRewardRisk', 0.5],
    ['minLiqToStopRatio', 1],
    ['stageDrawdownPause', 0.31],
    ['maxCostToProfitRatio', 1.5],
  ])('rechaza un riesgo que supera el tope duro (%s = %s)', (key, value) => {
    expect(() => parseGridHourlyConfig({ risk: { [key]: value } })).toThrow(new RegExp(key));
  });

  it('acepta los valores justo en el tope duro', () => {
    const risk = parseGridHourlyConfig({ risk: { maxDailyLossPct: 0.05, riskPerTrade: 0.05, maxLeverage: 5 } }).risk;
    expect([risk.maxDailyLossPct, risk.riskPerTrade, risk.maxLeverage]).toEqual([0.05, 0.05, 5]);
  });

  it('un riesgo con tipo equivocado se rechaza en vez de reemplazarse por los propios', () => {
    expect(gridHourlyConfigSchema.safeParse({ risk: 'abc' }).success).toBe(false);
    expect(gridHourlyConfigSchema.safeParse({ risk: 5 }).success).toBe(false);
    expect(gridHourlyConfigSchema.safeParse({ risk: null }).success).toBe(false);
    expect(gridHourlyConfigSchema.safeParse({ risk: [] }).success).toBe(false);
    expect(gridHourlyConfigSchema.safeParse({ risk: { riskPerTrade: '0.01' } }).success).toBe(false);
  });

  it('no cambió defaultRiskConfig: el riesgo propio no se filtra al riesgo por defecto', () => {
    expect(defaultRiskConfig.riskPerTrade).toBe(0.02);
    expect(defaultRiskConfig.maxConsecutiveLossesPerDay).toBe(2);
    expect('maxDailyLossPct' in defaultRiskConfig).toBe(false);
  });
});
