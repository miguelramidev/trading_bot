// Prueba la carga de datos del motor intradía (TB-43) contra una caché SQLite en memoria: la historia de cada serie antes de `from` (1h:
// `windowCandles` horas; 15m: la ventana o el percentil del ATR; 1d: `historyDays`; funding: 24 h), `to` recortado a la última vela de 5m de
// la caché, y el error con el comando a correr si faltan velas.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseTrendConfig } from '../config/trend.js';
import { MissingCandlesError, openCandleCache, saveBatch, type CandleCache } from '../market/candle-cache.js';
import { MissingFiltersError, saveFundingBatch, saveSymbolFilters } from '../market/funding-cache.js';
import {
  HOUR_MS,
  M5_MS,
  SYMBOL,
  T0,
  aggregate,
  candles5mFromLegs,
  fastHourly,
  fastTrend,
  fundingAt,
} from '../../tests/helpers/intraday-scenarios.js';
import { testFilters } from '../../tests/helpers/backtest-scenarios.js';
import { loadIntradayData } from './intraday-data.js';

const DAY_MS = 24 * HOUR_MS;
const DAYS = 8;
const candles5m = candles5mFromLegs([{ candles: DAYS * 288, to: 130 }]);
const dailyTrend = parseTrendConfig({ donchianPeriod: 2, historyDays: 3 });
const configs = { trend: fastTrend(), hourly: fastHourly, dailyTrend };
const FROM = T0 + 5 * DAY_MS;

let cache: CandleCache;

function saveAll(): void {
  saveBatch(cache, { candles: [...candles5m, ...aggregate(candles5m, '15m'), ...aggregate(candles5m, '1h'), ...aggregate(candles5m, '1d')], gaps: [] });
  saveFundingBatch(cache, SYMBOL, [fundingAt(T0), fundingAt(T0 + 8 * HOUR_MS)], { from: T0, to: T0 + DAYS * DAY_MS });
  saveSymbolFilters(cache, testFilters(SYMBOL), 1_700_000_000_000);
}

beforeEach(() => {
  cache = openCandleCache(':memory:');
});
afterEach(() => {
  cache.close();
});

describe('loadIntradayData', () => {
  it('lee cada serie con su historia antes de `from` y las de 5m desde `from`', () => {
    saveAll();
    const data = loadIntradayData(cache, { symbol: SYMBOL, from: FROM, to: FROM + DAY_MS }, configs);
    expect(data.candles5m[0]?.openTime).toBe(FROM);
    expect(data.candles1h[0]?.openTime).toBe(FROM - 80 * HOUR_MS); // windowCandles de 1h
    expect(data.candles15m[0]?.openTime).toBe(FROM - 35 * HOUR_MS); // 140 velas de 15m (más que 1 día de percentil)
    expect(data.candles1d[0]?.openTime).toBe(FROM - 3 * DAY_MS); // historyDays
    expect(data.funding.every((row) => row.fundingTime >= FROM - DAY_MS)).toBe(true);
    expect(data.to).toBe(FROM + DAY_MS);
    expect(data.candles5m.at(-1)?.openTime).toBe(FROM + DAY_MS - M5_MS); // `to` no se incluye
  });

  it('el percentil del ATR pide más historia de 15m que la ventana si son más días', () => {
    saveAll();
    const longer = { ...configs, trend: fastTrend('atr', { atrPercentileDays: 2 }) };
    const data = loadIntradayData(cache, { symbol: SYMBOL, from: FROM, to: FROM + DAY_MS }, longer);
    expect(data.candles15m[0]?.openTime).toBe(FROM - 2 * DAY_MS);
  });

  it('recorta `to` a la última vela de 5m de la caché y trae los inicios de tramo y la tendencia diaria alineados', () => {
    saveAll();
    const data = loadIntradayData(cache, { symbol: SYMBOL, from: FROM, to: T0 + 30 * DAY_MS }, configs);
    expect(data.to).toBe(T0 + DAYS * DAY_MS);
    expect(data.starts15m).toHaveLength(data.candles15m.length);
    expect(data.starts1h.every((start) => start === 0)).toBe(true);
    expect(data.dailyTrends).toHaveLength(data.candles1d.length);
    expect(data.filtersFetchedAt).toBe(1_700_000_000_000);
  });

  it('sin velas de 5m falla con el comando a correr', () => {
    expect(() => loadIntradayData(cache, { symbol: SYMBOL, from: FROM, to: FROM + DAY_MS }, configs)).toThrow(MissingCandlesError);
    expect(() => loadIntradayData(cache, { symbol: SYMBOL, from: FROM, to: FROM + DAY_MS }, configs)).toThrow(/candles:sync --symbol BTCUSDT --interval 5m/);
  });

  it('sin filtros del par falla con MissingFiltersError', () => {
    saveAll();
    cache.prepare('DELETE FROM symbol_filters').run();
    expect(() => loadIntradayData(cache, { symbol: SYMBOL, from: FROM, to: FROM + DAY_MS }, configs)).toThrow(MissingFiltersError);
  });
});
