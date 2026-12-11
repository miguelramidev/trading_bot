// Prueba la configuración del régimen de 1h (TB-43): valores por defecto, cada refinamiento, claves desconocidas y tipos inválidos.
import { describe, expect, it } from 'vitest';
import { defaultHourlyRegimeConfig, hourlyRegimeConfigSchema, parseHourlyRegimeConfig } from './hourly-regime.js';

describe('configuración del régimen de 1h: valores por defecto', () => {
  it('trae los valores acordados en el diseño', () => {
    expect(defaultHourlyRegimeConfig).toEqual({
      adxPeriod: 14,
      adxTrendMin: 25,
      adxRangeMax: 20,
      emaFastPeriod: 50,
      emaSlowPeriod: 200,
      windowCandles: 1000,
    });
  });

  it('parseHourlyRegimeConfig() sin argumentos da los mismos valores', () => {
    expect(parseHourlyRegimeConfig()).toEqual(defaultHourlyRegimeConfig);
  });

  it('un valor pasado reemplaza solo ese y deja el resto por defecto', () => {
    const config = parseHourlyRegimeConfig({ adxTrendMin: 30 });
    expect(config.adxTrendMin).toBe(30);
    expect(config.adxRangeMax).toBe(20);
    expect(config.windowCandles).toBe(1000);
  });
});

describe('configuración del régimen de 1h: refinamientos', () => {
  it('rechaza adxRangeMax mayor que adxTrendMin y acepta que sean iguales', () => {
    expect(() => parseHourlyRegimeConfig({ adxRangeMax: 26 })).toThrow(/adxRangeMax/);
    expect(parseHourlyRegimeConfig({ adxRangeMax: 25 }).adxRangeMax).toBe(25);
  });

  it('rechaza emaFastPeriod igual o mayor que emaSlowPeriod', () => {
    expect(() => parseHourlyRegimeConfig({ emaFastPeriod: 200 })).toThrow(/emaFastPeriod/);
    expect(() => parseHourlyRegimeConfig({ emaFastPeriod: 201 })).toThrow(/emaFastPeriod/);
    expect(parseHourlyRegimeConfig({ emaFastPeriod: 199 }).emaFastPeriod).toBe(199);
  });

  it('rechaza windowCandles menor que emaSlowPeriod × 4 y acepta justo el borde', () => {
    expect(() => parseHourlyRegimeConfig({ windowCandles: 799 })).toThrow(/windowCandles/);
    expect(parseHourlyRegimeConfig({ windowCandles: 800 }).windowCandles).toBe(800);
  });

  it('el borde de windowCandles sigue a emaSlowPeriod', () => {
    expect(() => parseHourlyRegimeConfig({ emaSlowPeriod: 100, windowCandles: 399 })).toThrow(/windowCandles/);
    expect(parseHourlyRegimeConfig({ emaSlowPeriod: 100, windowCandles: 400 }).windowCandles).toBe(400);
  });

  it('el mensaje de error nombra el parámetro inválido', () => {
    expect(() => parseHourlyRegimeConfig({ windowCandles: 10 })).toThrow(/Configuración del régimen de 1h inválida[\s\S]*windowCandles/);
  });
});

describe('configuración del régimen de 1h: entrada inválida', () => {
  it('rechaza claves desconocidas', () => {
    expect(() => parseHourlyRegimeConfig({ adxPeriodo: 14 })).toThrow(/adxPeriodo|Unrecognized/i);
    expect(hourlyRegimeConfigSchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it.each([
    ['adxPeriod', 0],
    ['adxPeriod', -1],
    ['adxPeriod', 1.5],
    ['adxPeriod', '14'],
    ['adxPeriod', null],
    ['adxPeriod', Number.NaN],
    ['adxTrendMin', 0],
    ['adxTrendMin', 101],
    ['adxTrendMin', Number.POSITIVE_INFINITY],
    ['adxRangeMax', 0],
    ['emaFastPeriod', 0],
    ['emaSlowPeriod', 2.5],
    ['windowCandles', 0],
    ['windowCandles', '1000'],
  ])('rechaza %s = %s', (key, value) => {
    expect(hourlyRegimeConfigSchema.safeParse({ [key]: value }).success).toBe(false);
  });

  it('acepta adxTrendMin 100 (borde superior del ADX)', () => {
    expect(parseHourlyRegimeConfig({ adxTrendMin: 100 }).adxTrendMin).toBe(100);
  });
});
