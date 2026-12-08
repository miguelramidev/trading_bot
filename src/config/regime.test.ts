// Prueba la configuración del detector de régimen: defaults, valores parciales y rechazo de valores inválidos.
import { describe, expect, it } from 'vitest';
import { defaultRegimeConfig, parseRegimeConfig } from './regime.js';

describe('parseRegimeConfig', () => {
  it('con {} devuelve los valores por defecto documentados', () => {
    expect(parseRegimeConfig({})).toEqual({
      adxPeriod: 14,
      adxTrendMin: 25,
      adxRangeMax: 20,
      emaFastPeriod: 50,
      emaSlowPeriod: 200,
      bollingerPeriod: 20,
      bollingerStdDevs: 2,
      widthMedianWindow: 100,
      confirmCandles: 2,
      warmupCandles: 500,
      candleIntervalMs: 14_400_000,
    });
  });

  it('rechaza una clave desconocida (por ejemplo, un error de tipeo)', () => {
    expect(() => parseRegimeConfig({ adxTrendMn: 30 })).toThrow(/Configuración de régimen inválida/);
  });

  it('rechaza adxTrendMin y adxRangeMax mayores que 100; acepta 100 exacto', () => {
    expect(() => parseRegimeConfig({ adxTrendMin: 100.5 })).toThrow(/adxTrendMin/);
    expect(() => parseRegimeConfig({ adxRangeMax: 101, adxTrendMin: 100 })).toThrow(/adxRangeMax/);
    expect(() => parseRegimeConfig({ adxTrendMin: 100 })).not.toThrow();
  });

  it('rechaza warmupCandles menor que emaSlowPeriod; acepta igual', () => {
    expect(() => parseRegimeConfig({ warmupCandles: 199 })).toThrow(/warmupCandles/);
    expect(() => parseRegimeConfig({ warmupCandles: 200 })).not.toThrow();
    expect(() => parseRegimeConfig({ emaSlowPeriod: 600, emaFastPeriod: 50 })).toThrow(/warmupCandles/);
  });

  it('rechaza warmupCandles y candleIntervalMs en 0, negativos o decimales', () => {
    for (const bad of [0, -1, 1.5]) {
      expect(() => parseRegimeConfig({ warmupCandles: bad }), `warmup ${bad}`).toThrow();
      expect(() => parseRegimeConfig({ candleIntervalMs: bad }), `intervalo ${bad}`).toThrow();
    }
  });

  it('sin argumentos también da los defaults, igual que defaultRegimeConfig', () => {
    expect(parseRegimeConfig()).toEqual(defaultRegimeConfig);
    expect(defaultRegimeConfig.confirmCandles).toBe(2);
  });

  it('respeta lo que se pasa y completa el resto', () => {
    const config = parseRegimeConfig({ adxTrendMin: 30, confirmCandles: 3 });
    expect(config.adxTrendMin).toBe(30);
    expect(config.confirmCandles).toBe(3);
    expect(config.emaSlowPeriod).toBe(200);
  });

  it('acepta adxRangeMax igual a adxTrendMin', () => {
    expect(() => parseRegimeConfig({ adxRangeMax: 25, adxTrendMin: 25 })).not.toThrow();
  });

  it('rechaza adxRangeMax mayor que adxTrendMin', () => {
    expect(() => parseRegimeConfig({ adxRangeMax: 30, adxTrendMin: 25 })).toThrow(/adxRangeMax/);
  });

  it('rechaza emaFast igual o mayor que emaSlow', () => {
    expect(() => parseRegimeConfig({ emaFastPeriod: 200, emaSlowPeriod: 200 })).toThrow(/emaFastPeriod/);
    expect(() => parseRegimeConfig({ emaFastPeriod: 300 })).toThrow(/emaFastPeriod/);
  });

  it.each([
    ['período 0', { adxPeriod: 0 }],
    ['período negativo', { emaFastPeriod: -5 }],
    ['período decimal', { bollingerPeriod: 20.5 }],
    ['texto en vez de número', { adxTrendMin: '25' }],
    ['null', { confirmCandles: null }],
    ['NaN', { adxRangeMax: Number.NaN }],
    ['Infinity en un entero', { widthMedianWindow: Number.POSITIVE_INFINITY }],
    ['confirmCandles 0', { confirmCandles: 0 }],
    ['desvíos 0', { bollingerStdDevs: 0 }],
    ['umbral negativo', { adxTrendMin: -1 }],
  ])('rechaza %s', (_name, source) => {
    expect(() => parseRegimeConfig(source)).toThrow(/Configuración de régimen inválida/);
  });

  it('el mensaje de error lista el parámetro inválido', () => {
    expect(() => parseRegimeConfig({ adxPeriod: 0, confirmCandles: -1 })).toThrow(/adxPeriod[\s\S]*confirmCandles/);
  });
});
