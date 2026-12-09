// Prueba la configuración del Futures Grid neutral (TB-8): valores por defecto, límites de cada parámetro
// y que una clave desconocida o un valor de otro tipo se rechacen con un mensaje que nombra el parámetro.
import { describe, expect, it } from 'vitest';
import { defaultGridConfig, gridConfigSchema, parseGridConfig } from './grid.js';

describe('parseGridConfig', () => {
  it('sin argumentos devuelve los valores por defecto documentados', () => {
    expect(parseGridConfig()).toEqual({
      enabled: false,
      rangeCandles: 40,
      minGridSpacing: 0.004,
      minGrids: 4,
      maxGrids: 50,
      maxAbsFundingRate: 0.0005,
      atrPeriod: 14,
      stopAtrMultiple: 1,
      worstCaseLossBudget: 0.05,
      makerFeeRate: 0.0002,
      minProfitToFeeRatio: 2,
      adxPeriod: 14,
      closeAdxMin: 25,
    });
    expect(defaultGridConfig).toEqual(parseGridConfig({}));
  });

  it('el Grid viene pausado (enabled false) y se habilita pasando enabled: true', () => {
    expect(defaultGridConfig.enabled).toBe(false);
    expect(parseGridConfig({ enabled: true }).enabled).toBe(true);
    expect(() => parseGridConfig({ enabled: 'si' })).toThrow(/enabled/);
  });

  it.each([1, 0, 'true', null, [], {}])('enabled rechaza el valor %j nombrando el parámetro', (value) => {
    expect(() => parseGridConfig({ enabled: value })).toThrow(/enabled/);
  });

  it('enabled en undefined cae al valor por defecto (pausado)', () => {
    expect(parseGridConfig({ enabled: undefined }).enabled).toBe(false);
  });

  it('adjustCoef ya no existe: pasarlo se rechaza nombrándolo y no está en los valores por defecto', () => {
    expect(() => parseGridConfig({ adjustCoef: 0.8 })).toThrow(/adjustCoef/);
    expect(defaultGridConfig).not.toHaveProperty('adjustCoef');
  });

  it('completa lo que falta y respeta lo que se pasa', () => {
    const config = parseGridConfig({ maxGrids: 30, closeAdxMin: 30 });
    expect(config.maxGrids).toBe(30);
    expect(config.closeAdxMin).toBe(30);
    expect(config.rangeCandles).toBe(40);
  });

  it('rechaza una clave desconocida nombrándola', () => {
    expect(() => parseGridConfig({ rangeCandle: 40 })).toThrow(/rangeCandle/);
  });

  it('rangeCandles acepta 30 y 50, y rechaza 29, 51 y decimales', () => {
    expect(parseGridConfig({ rangeCandles: 30 }).rangeCandles).toBe(30);
    expect(parseGridConfig({ rangeCandles: 50 }).rangeCandles).toBe(50);
    expect(() => parseGridConfig({ rangeCandles: 29 })).toThrow(/rangeCandles/);
    expect(() => parseGridConfig({ rangeCandles: 51 })).toThrow(/rangeCandles/);
    expect(() => parseGridConfig({ rangeCandles: 40.5 })).toThrow(/rangeCandles/);
  });

  it('worstCaseLossBudget acepta 0.05 y rechaza más, cero y negativos', () => {
    expect(parseGridConfig({ worstCaseLossBudget: 0.05 }).worstCaseLossBudget).toBe(0.05);
    expect(() => parseGridConfig({ worstCaseLossBudget: 0.0501 })).toThrow(/worstCaseLossBudget/);
    expect(() => parseGridConfig({ worstCaseLossBudget: 0 })).toThrow(/worstCaseLossBudget/);
    expect(() => parseGridConfig({ worstCaseLossBudget: -0.01 })).toThrow(/worstCaseLossBudget/);
  });

  it('rechaza minGrids mayor que maxGrids y acepta que sean iguales', () => {
    expect(() => parseGridConfig({ minGrids: 10, maxGrids: 5 })).toThrow(/minGrids/);
    expect(parseGridConfig({ minGrids: 5, maxGrids: 5 }).maxGrids).toBe(5);
  });

  it('rechaza minGrids menor que 2', () => {
    expect(() => parseGridConfig({ minGrids: 1 })).toThrow(/minGrids/);
  });

  it('rechaza valores de otro tipo, NaN e infinitos', () => {
    expect(() => parseGridConfig({ minGridSpacing: '0.004' })).toThrow(/minGridSpacing/);
    expect(() => parseGridConfig({ minGridSpacing: Number.NaN })).toThrow(/minGridSpacing/);
    expect(() => parseGridConfig({ minGridSpacing: 0 })).toThrow(/minGridSpacing/);
    expect(() => parseGridConfig({ maxAbsFundingRate: Number.POSITIVE_INFINITY })).toThrow(/maxAbsFundingRate/);
    expect(() => parseGridConfig({ maxAbsFundingRate: null })).toThrow(/maxAbsFundingRate/);
    expect(() => parseGridConfig({ closeAdxMin: 101 })).toThrow(/closeAdxMin/);
    expect(() => parseGridConfig({ atrPeriod: 0 })).toThrow(/atrPeriod/);
  });

  it('lista todos los parámetros inválidos juntos', () => {
    expect(() => parseGridConfig({ rangeCandles: 5, atrPeriod: -1 })).toThrow(/rangeCandles[\s\S]*atrPeriod/);
  });
});

describe('gridConfigSchema', () => {
  it('no deja pasar una clave desconocida', () => {
    expect(gridConfigSchema.safeParse({ foo: 1 }).success).toBe(false);
  });
});
