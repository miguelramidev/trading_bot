// Prueba la configuración del mercado: defaults, valores parciales y rechazo de valores inválidos.
import { describe, expect, it } from 'vitest';
import { defaultMarketConfig, parseMarketConfig } from './market.js';

describe('parseMarketConfig', () => {
  it('con {} devuelve los valores por defecto documentados', () => {
    expect(parseMarketConfig({})).toEqual({
      symbols: ['SOLUSDT', 'XRPUSDT', 'BNBUSDT', 'NEARUSDT', 'AAVEUSDT'],
      intervals: ['1h', '4h', '1d'],
      historyCandles: 1000,
      restBaseUrl: 'https://fapi.binance.com',
      wsBaseUrl: 'wss://fstream.binance.com/market/stream',
      restTimeoutMs: 10_000,
      restMaxRetries: 3,
      reconnectBaseMs: 1_000,
      reconnectMaxMs: 60_000,
      staleAfterMs: 120_000,
      stalledWarnMs: 300_000,
      weightLimit1m: 2_400,
      weightSoftRatio: 0.6,
      rateLimitFallbackMs: 60_000,
      clockSkewWarnMs: 1_000,
      clockMaxRttMs: 2_000,
      exchangeInfoRefreshMs: 86_400_000,
    });
    expect(parseMarketConfig()).toEqual(defaultMarketConfig);
  });

  it.each([
    ['clave desconocida', { symbol: ['SOLUSDT'] }],
    ['par repetido', { symbols: ['SOLUSDT', 'SOLUSDT'] }],
    ['par sin USDT', { symbols: ['SOLBTC'] }],
    ['par en minúsculas', { symbols: ['solusdt'] }],
    ['sin pares', { symbols: [] }],
    ['sin temporalidades', { intervals: [] }],
    ['temporalidad repetida', { intervals: ['1h', '1h'] }],
    ['temporalidad desconocida', { intervals: ['5m'] }],
    ['historyCandles mayor que 1500', { historyCandles: 1501 }],
    ['base mayor que máximo', { reconnectBaseMs: 70_000 }],
    ['weightSoftRatio mayor que 1', { weightSoftRatio: 1.1 }],
    ['restMaxRetries negativo', { restMaxRetries: -1 }],
    ['timeout decimal', { restTimeoutMs: 1.5 }],
  ])('rechaza %s', (_name, source) => {
    expect(() => parseMarketConfig(source)).toThrow(/Configuración de mercado inválida/);
  });

  it('acepta restMaxRetries en 0 y respeta lo que se pasa', () => {
    const config = parseMarketConfig({ restMaxRetries: 0, wsBaseUrl: 'ws://127.0.0.1:1234/stream' });
    expect(config.restMaxRetries).toBe(0);
    expect(config.wsBaseUrl).toBe('ws://127.0.0.1:1234/stream');
    expect(config.historyCandles).toBe(1000);
  });
});

describe('parseMarketConfig: bordes por parámetro', () => {
  const positiveKeys = [
    'historyCandles',
    'restTimeoutMs',
    'reconnectBaseMs',
    'reconnectMaxMs',
    'staleAfterMs',
    'stalledWarnMs',
    'weightLimit1m',
    'rateLimitFallbackMs',
    'clockSkewWarnMs',
    'clockMaxRttMs',
    'exchangeInfoRefreshMs',
  ];

  describe.each(positiveKeys)('%s', (key) => {
    it.each([
      ['cero', 0],
      ['negativo', -1],
      ['decimal', 1.5],
      ['texto numérico', '10'],
      ['nulo', null],
      ['NaN', Number.NaN],
      ['infinito', Number.POSITIVE_INFINITY],
      ['lista', [1]],
    ])('rechaza %s y nombra el parámetro', (_name, value) => {
      expect(() => parseMarketConfig({ [key]: value })).toThrow(new RegExp(`- ${key}:`));
    });

    it('acepta un entero positivo', () => {
      const value = key === 'historyCandles' ? 1 : 5_000; // reconnectMaxMs no puede quedar bajo la base por defecto (1000)
      expect(parseMarketConfig({ [key]: value })).toMatchObject({ [key]: value });
    });
  });

  it('historyCandles acepta 1 y 1500 y rechaza 0 y 1501', () => {
    expect(parseMarketConfig({ historyCandles: 1 }).historyCandles).toBe(1);
    expect(parseMarketConfig({ historyCandles: 1500 }).historyCandles).toBe(1500);
    expect(() => parseMarketConfig({ historyCandles: 0 })).toThrow(/historyCandles/);
    expect(() => parseMarketConfig({ historyCandles: 1501 })).toThrow(/historyCandles/);
  });

  it('restMaxRetries acepta 0 y rechaza negativos, decimales y texto', () => {
    expect(parseMarketConfig({ restMaxRetries: 0 }).restMaxRetries).toBe(0);
    for (const bad of [-1, 0.5, '3', null]) {
      expect(() => parseMarketConfig({ restMaxRetries: bad })).toThrow(/restMaxRetries/);
    }
  });

  it('weightSoftRatio acepta (0, 1] y rechaza 0, negativos, mayores que 1 y texto', () => {
    expect(parseMarketConfig({ weightSoftRatio: 1 }).weightSoftRatio).toBe(1);
    expect(parseMarketConfig({ weightSoftRatio: 0.01 }).weightSoftRatio).toBe(0.01);
    for (const bad of [0, -0.5, 1.0001, '0.6', Number.NaN]) {
      expect(() => parseMarketConfig({ weightSoftRatio: bad })).toThrow(/weightSoftRatio/);
    }
  });

  it('reconnectBaseMs igual a reconnectMaxMs es válido; mayor no, y el error nombra reconnectBaseMs', () => {
    expect(parseMarketConfig({ reconnectBaseMs: 5_000, reconnectMaxMs: 5_000 })).toMatchObject({ reconnectBaseMs: 5_000 });
    expect(() => parseMarketConfig({ reconnectBaseMs: 5_001, reconnectMaxMs: 5_000 })).toThrow(/reconnectBaseMs/);
  });

  it.each([
    ['con dígitos (como 1000SHIBUSDT)', '1000SHIBUSDT'],
    ['con un solo carácter antes de USDT', 'AUSDT'],
  ])('acepta un par %s', (_name, symbol) => {
    expect(parseMarketConfig({ symbols: [symbol] }).symbols).toEqual([symbol]);
  });

  it.each([
    ['solo USDT', 'USDT'],
    ['con guion bajo', 'SOL_USDT'],
    ['con espacio', 'SOL USDT'],
    ['con eñe y acento', 'ÑANDÚUSDT'],
    ['con salto de línea al final', 'SOLUSDT\n'],
    ['vacío', ''],
    ['de otra cotización', 'SOLBUSD'],
    ['con USDT en el medio', 'SOLUSDTX'],
  ])('rechaza un par %s', (_name, symbol) => {
    expect(() => parseMarketConfig({ symbols: [symbol] })).toThrow(/symbols/);
  });

  it.each([
    ['un texto en vez de lista', 'SOLUSDT'],
    ['null', null],
    ['un número dentro de la lista', [5]],
    ['null dentro de la lista', [null]],
  ])('rechaza symbols con %s', (_name, symbols) => {
    expect(() => parseMarketConfig({ symbols })).toThrow(/symbols/);
  });

  it('el error por pares repetidos nombra symbols y la causa', () => {
    expect(() => parseMarketConfig({ symbols: ['SOLUSDT', 'XRPUSDT', 'SOLUSDT'] })).toThrow(/symbols: .*repetidos/);
  });

  it.each([
    ['15m', ['15m']],
    ['las tres', ['15m', '1h', '4h']],
  ])('acepta intervals con %s', (_name, intervals) => {
    expect(parseMarketConfig({ intervals }).intervals).toEqual(intervals);
  });

  it.each([
    ['mayúscula', ['1H']],
    ['en minutos no soportados', ['5m']],
    ['un número', [60]],
    ['un texto', '1h'],
  ])('rechaza intervals con %s', (_name, intervals) => {
    expect(() => parseMarketConfig({ intervals })).toThrow(/intervals/);
  });

  it('el error por temporalidades repetidas nombra intervals', () => {
    expect(() => parseMarketConfig({ intervals: ['4h', '4h'] })).toThrow(/intervals: .*repetidas/);
  });

  it.each([
    ['wsBaseUrl', ''],
    ['wsBaseUrl', 5],
    ['restBaseUrl', ''],
    ['restBaseUrl', 'fapi.binance.com'],
    ['restBaseUrl', 'no es una url'],
    ['restBaseUrl', null],
  ])('rechaza %s con el valor %j', (key, value) => {
    expect(() => parseMarketConfig({ [key]: value })).toThrow(new RegExp(`- ${key}:`));
  });

  it('wsBaseUrl acepta un servidor local con puerto y la URL real', () => {
    expect(parseMarketConfig({ wsBaseUrl: 'ws://127.0.0.1:43211/market/stream' }).wsBaseUrl).toBe('ws://127.0.0.1:43211/market/stream');
    expect(parseMarketConfig({ wsBaseUrl: 'wss://fstream.binance.com/market/stream' }).wsBaseUrl).toBe('wss://fstream.binance.com/market/stream');
  });

  it('restBaseUrl acepta una URL https', () => {
    expect(parseMarketConfig({ restBaseUrl: 'https://fapi.binance.com' }).restBaseUrl).toBe('https://fapi.binance.com');
  });

  it('un valor parcial no cambia los demás por defecto', () => {
    const config = parseMarketConfig({ staleAfterMs: 50 });
    expect(config.staleAfterMs).toBe(50);
    expect(config).toEqual({ ...defaultMarketConfig, staleAfterMs: 50 });
  });

  it('el mensaje lista todos los problemas juntos, uno por parámetro', () => {
    let message = '';
    try {
      parseMarketConfig({ historyCandles: 0, restTimeoutMs: -5, extra: 1 });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('historyCandles');
    expect(message).toContain('restTimeoutMs');
    expect(message).toContain('extra');
  });

  it.each([
    ['null', null],
    ['una lista', []],
    ['un texto', 'symbols'],
    ['un número', 5],
  ])('rechaza una configuración que es %s con el mensaje de la configuración', (_name, source) => {
    expect(() => parseMarketConfig(source as never)).toThrow(/Configuración de mercado inválida/);
  });

  it('cada llamada devuelve listas propias: modificar una no cambia los valores por defecto', () => {
    const first = parseMarketConfig({});
    first.symbols.push('DOGEUSDT');
    first.intervals.pop();
    const second = parseMarketConfig({});
    expect(second.symbols).toEqual(['SOLUSDT', 'XRPUSDT', 'BNBUSDT', 'NEARUSDT', 'AAVEUSDT']);
    expect(second.intervals).toEqual(['1h', '4h', '1d']);
    expect(defaultMarketConfig.symbols).toHaveLength(5);
  });
});
