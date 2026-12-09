// Tests de la configuración de la caché de velas: valores por defecto, límites de pageSize, claves desconocidas y dbPath vacío.
import { describe, expect, it } from 'vitest';
import { defaultCandleCacheConfig, parseCandleCacheConfig } from './candle-cache.js';

describe('parseCandleCacheConfig', () => {
  it('sin argumentos devuelve los valores por defecto', () => {
    const expected = {
      dbPath: 'data/candles/candles.db',
      earliestFrom: '2019-09-01',
      pageSize: 1000,
      fundingPageSize: 1000,
      maxFundingGapMs: 32_400_000,
    };
    expect(parseCandleCacheConfig()).toEqual(expected);
    expect(defaultCandleCacheConfig).toEqual(expected);
  });

  it('completa lo que falta y respeta lo que se da', () => {
    const base = { dbPath: 'data/candles/candles.db', earliestFrom: '2019-09-01', pageSize: 1000, fundingPageSize: 1000, maxFundingGapMs: 32_400_000 };
    expect(parseCandleCacheConfig({ pageSize: 500 })).toEqual({ ...base, pageSize: 500 });
    expect(parseCandleCacheConfig({ dbPath: '/tmp/x.db' })).toEqual({ ...base, dbPath: '/tmp/x.db' });
  });

  it('acepta fundingPageSize 1 y 1000 y rechaza lo que pasa de 1000 o no es entero positivo', () => {
    expect(parseCandleCacheConfig({ fundingPageSize: 1 }).fundingPageSize).toBe(1);
    expect(parseCandleCacheConfig({ fundingPageSize: 1000 }).fundingPageSize).toBe(1000);
    for (const value of [1001, 1500, 0, -1, 1.5, Number.NaN, '1000', null]) {
      expect(() => parseCandleCacheConfig({ fundingPageSize: value })).toThrow(/fundingPageSize/);
    }
  });

  it('rechaza un maxFundingGapMs no positivo o no entero', () => {
    expect(parseCandleCacheConfig({ maxFundingGapMs: 1 }).maxFundingGapMs).toBe(1);
    for (const value of [0, -5, 1.5, '9h', null]) {
      expect(() => parseCandleCacheConfig({ maxFundingGapMs: value })).toThrow(/maxFundingGapMs/);
    }
  });

  it('respeta un earliestFrom propio', () => {
    expect(parseCandleCacheConfig({ earliestFrom: '2021-03-15' }).earliestFrom).toBe('2021-03-15');
  });

  it.each(['2019-13-01', '2019-02-30', '2019-9-1', '20190901', 'ayer', '', 5, null])('rechaza earliestFrom %s', (value) => {
    expect(() => parseCandleCacheConfig({ earliestFrom: value })).toThrow(/earliestFrom/);
  });

  it('acepta los extremos 1 y 1500', () => {
    expect(parseCandleCacheConfig({ pageSize: 1 }).pageSize).toBe(1);
    expect(parseCandleCacheConfig({ pageSize: 1500 }).pageSize).toBe(1500);
  });

  it.each([0, 1501, -1, 1.5, Number.NaN, '1000', null])('rechaza pageSize %s', (value) => {
    expect(() => parseCandleCacheConfig({ pageSize: value })).toThrow(/pageSize/);
  });

  it('rechaza un dbPath vacío o que no es texto', () => {
    expect(() => parseCandleCacheConfig({ dbPath: '' })).toThrow(/dbPath/);
    expect(() => parseCandleCacheConfig({ dbPath: 5 })).toThrow(/dbPath/);
  });

  it('rechaza una clave desconocida', () => {
    expect(() => parseCandleCacheConfig({ pagesize: 100 })).toThrow(/Configuración de la caché de velas inválida/);
  });

  it('lista todos los parámetros inválidos juntos', () => {
    expect(() => parseCandleCacheConfig({ dbPath: '', pageSize: 0 })).toThrow(/dbPath[\s\S]*pageSize/);
  });
});
