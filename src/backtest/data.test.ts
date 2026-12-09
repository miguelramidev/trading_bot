// Prueba la carga de datos del backtest (TB-16) contra una caché SQLite en memoria: la historia empieza en `from − historyCandles × 4h`,
// el funding en `from − 24 h`, `to` no se incluye, los huecos se informan, faltan datos -> los tres errores `Missing*Error`, y
// `assembleSymbolData` arma la línea de régimen y los inicios de tramo sin tocar la caché.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FundingRateRow } from '../exchange/types.js';
import { MissingCandlesError, openCandleCache, saveBatch, type CandleCache } from '../market/candle-cache.js';
import { MissingFiltersError, MissingFundingError, saveFundingBatch, saveSymbolFilters } from '../market/funding-cache.js';
import {
  FOUR_HOURS_MS,
  HOUR_MS,
  T0,
  aggregate4h,
  cycleBars,
  fastRegimeConfig,
  rawFrom1h,
  testFilters,
  toCandle,
} from '../../tests/helpers/backtest-scenarios.js';
import { assembleSymbolData, FUNDING_LOOKBACK_MS, loadBacktestData } from './data.js';

const SYMBOL = 'SOLUSDT';
const HISTORY = 5; // velas de 4h de historia en estas pruebas
/** 400 velas de 1h (16 días + 16 h) desde T0, en ciclos sin señales relevantes para esta prueba. */
const bars1h = cycleBars([{ trend: 400, pullback: 0, after: 'flat' }]).slice(0, 400);
const bars4h = aggregate4h(bars1h);

const FROM = T0 + 200 * HOUR_MS; // alineado a 4h
const TO = T0 + 300 * HOUR_MS; // alineado a 4h

let cache: CandleCache;

function saveCandles(symbol = SYMBOL): void {
  saveBatch(cache, {
    candles: [...bars1h.map((b) => toCandle(b, symbol, '1h')), ...bars4h.map((b) => toCandle(b, symbol, '4h'))],
    gaps: [],
  });
}

function fundingRow(hours: number, markPrice: number | null = 100): FundingRateRow {
  return { symbol: SYMBOL, fundingTime: T0 + hours * HOUR_MS, fundingRate: 0.0001, markPrice };
}

function saveFunding(rows: readonly FundingRateRow[], fromH = 0, toH = 400): void {
  saveFundingBatch(cache, SYMBOL, rows, { from: T0 + fromH * HOUR_MS, to: T0 + toH * HOUR_MS });
}

const every8h = Array.from({ length: 51 }, (_, i) => fundingRow(i * 8)); // 0, 8, ..., 400 h

beforeEach(() => {
  cache = openCandleCache(':memory:');
});
afterEach(() => {
  cache.close();
});

describe('loadBacktestData: qué se lee', () => {
  beforeEach(() => {
    saveCandles();
    saveFunding(every8h);
    saveSymbolFilters(cache, testFilters(SYMBOL), 1_700_000_000_000);
  });

  it('las velas empiezan en from − historyCandles × 4h (historyFrom) y terminan en la última vela que cierra antes de `to`', () => {
    const data = loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO }, { historyCandles: HISTORY, regimeConfig: fastRegimeConfig });
    const historyFrom = FROM - HISTORY * FOUR_HOURS_MS;
    const symbol = data[SYMBOL];
    expect(symbol?.candles1h[0]?.openTime).toBe(historyFrom);
    expect(symbol?.candles4h[0]?.openTime).toBe(historyFrom);
    expect(symbol?.candles1h.at(-1)?.openTime).toBe(TO - HOUR_MS);
    expect(symbol?.candles4h.at(-1)?.openTime).toBe(TO - FOUR_HOURS_MS);
    expect(symbol?.candles1h).toHaveLength((TO - historyFrom) / HOUR_MS);
    expect(symbol?.candles4h).toHaveLength((TO - historyFrom) / FOUR_HOURS_MS);
  });

  it('`to` no es inclusivo: la vela que abre en `to` no se carga', () => {
    const symbol = loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO }, { historyCandles: HISTORY, regimeConfig: fastRegimeConfig })[SYMBOL];
    expect(symbol?.candles1h.some((c) => c.openTime >= TO)).toBe(false);
    expect(symbol?.candles4h.some((c) => c.openTime >= TO)).toBe(false);
  });

  it('el funding empieza 24 h antes de `from` y no incluye un cobro que cae justo en `to`', () => {
    expect(FUNDING_LOOKBACK_MS).toBe(24 * HOUR_MS);
    const symbol = loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO }, { historyCandles: HISTORY, regimeConfig: fastRegimeConfig })[SYMBOL];
    const times = symbol?.funding.map((r) => r.fundingTime) ?? [];
    expect(times[0]).toBe(FROM - 24 * HOUR_MS); // 176 h: es múltiplo de 8
    expect(times.at(-1)).toBeLessThan(TO);
    expect(times.every((t) => t >= FROM - 24 * HOUR_MS && t < TO)).toBe(true);
  });

  it('un cobro de funding que cae exactamente en `to` no entra', () => {
    const symbol = loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: T0 + 304 * HOUR_MS }, { historyCandles: HISTORY, regimeConfig: fastRegimeConfig })[SYMBOL];
    expect(symbol?.funding.at(-1)?.fundingTime).toBe(T0 + 296 * HOUR_MS);
  });

  it('trae los filtros guardados y cuándo se bajaron, y una lectura de régimen por vela de 4h', () => {
    const symbol = loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO }, { historyCandles: HISTORY, regimeConfig: fastRegimeConfig })[SYMBOL];
    expect(symbol?.symbol).toBe(SYMBOL);
    expect(symbol?.filters).toEqual(testFilters(SYMBOL));
    expect(symbol?.filtersFetchedAt).toBe(1_700_000_000_000);
    expect(symbol?.regimes).toHaveLength(symbol?.candles4h.length ?? -1);
    expect(symbol?.starts1h).toHaveLength(symbol?.candles1h.length ?? -1);
    expect(symbol?.starts4h).toHaveLength(symbol?.candles4h.length ?? -1);
  });

  it('con la historia por defecto (1000 velas de 4h) pide más velas de las que hay y avisa qué falta', () => {
    expect(() => loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO })).toThrow(MissingCandlesError);
  });

  it('sin huecos no informa huecos', () => {
    const symbol = loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO }, { historyCandles: HISTORY, regimeConfig: fastRegimeConfig })[SYMBOL];
    expect(symbol?.candleGaps).toEqual({ '1h': [], '4h': [] });
    expect(symbol?.starts1h.every((s) => s === 0)).toBe(true);
  });
});

describe('loadBacktestData: huecos', () => {
  it('informa el hueco de velas registrado y el funding con más de 9 h entre cobros', () => {
    // sin la vela de 1h de la hora 250 (registrada como hueco real de Binance)
    const gapTime = T0 + 250 * HOUR_MS;
    saveBatch(cache, {
      candles: [
        ...bars1h.filter((b) => b.openTime !== gapTime).map((b) => toCandle(b, SYMBOL, '1h')),
        ...bars4h.map((b) => toCandle(b, SYMBOL, '4h')),
      ],
      gaps: [{ symbol: SYMBOL, interval: '1h', from: gapTime, to: gapTime, kind: 'gap' }],
    });
    // funding con un salto de 16 h (de 240 h a 256 h)
    saveFunding(every8h.filter((r) => r.fundingTime !== T0 + 248 * HOUR_MS));
    saveSymbolFilters(cache, testFilters(SYMBOL), 1);

    const symbol = loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO }, { historyCandles: HISTORY, regimeConfig: fastRegimeConfig })[SYMBOL];
    expect(symbol?.candleGaps['1h']).toEqual([{ from: gapTime, to: gapTime, kind: 'gap' }]);
    expect(symbol?.candleGaps['4h']).toEqual([]);
    expect(symbol?.candles1h.some((c) => c.openTime === gapTime)).toBe(false);
    expect(symbol?.fundingGaps).toEqual([{ from: T0 + 240 * HOUR_MS, to: T0 + 256 * HOUR_MS }]);
    // el inicio del tramo posterior al hueco queda marcado
    const index = symbol?.candles1h.findIndex((c) => c.openTime === gapTime + HOUR_MS) ?? -1;
    expect(symbol?.starts1h[index]).toBe(index);
    expect(symbol?.starts1h[index - 1]).toBe(0);
  });
});

describe('loadBacktestData: faltan datos', () => {
  it('sin velas de 1h/4h en la caché tira MissingCandlesError con el comando que las baja', () => {
    expect(() => loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO }, { historyCandles: HISTORY })).toThrow(MissingCandlesError);
    expect(() => loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO }, { historyCandles: HISTORY })).toThrow(/candles:sync/);
  });

  it('con velas pero sin funding tira MissingFundingError con el comando que lo baja', () => {
    saveCandles();
    expect(() => loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO }, { historyCandles: HISTORY })).toThrow(MissingFundingError);
    expect(() => loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO }, { historyCandles: HISTORY })).toThrow(/funding:sync/);
  });

  it('con funding que no cubre las 24 h previas a `from` tira MissingFundingError', () => {
    saveCandles();
    saveFunding(every8h, 200, 400); // empieza en `from`, no 24 h antes
    expect(() => loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO }, { historyCandles: HISTORY })).toThrow(MissingFundingError);
  });

  it('con velas y funding pero sin filtros tira MissingFiltersError', () => {
    saveCandles();
    saveFunding(every8h);
    expect(() => loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO }, { historyCandles: HISTORY })).toThrow(MissingFiltersError);
  });

  it('si el segundo par no tiene datos, el error es del segundo par (no devuelve datos a medias)', () => {
    saveCandles();
    saveFunding(every8h);
    saveSymbolFilters(cache, testFilters(SYMBOL), 1);
    expect(() => loadBacktestData(cache, { symbols: [SYMBOL, 'ETHUSDT'], from: FROM, to: TO }, { historyCandles: HISTORY })).toThrow(/ETHUSDT/);
  });

  it('con historia que se pasa del inicio de lo descargado tira MissingCandlesError', () => {
    saveCandles();
    saveFunding(every8h);
    saveSymbolFilters(cache, testFilters(SYMBOL), 1);
    // 50 velas de 4h = 200 h antes de `from` queda antes de T0
    expect(() => loadBacktestData(cache, { symbols: [SYMBOL], from: FROM, to: TO }, { historyCandles: 60 })).toThrow(MissingCandlesError);
  });
});

describe('assembleSymbolData', () => {
  it('arma regímenes e inicios de tramo sin tocar ninguna caché', () => {
    const raw = rawFrom1h(SYMBOL, bars1h);
    const data = assembleSymbolData(SYMBOL, raw, fastRegimeConfig);
    expect(data.symbol).toBe(SYMBOL);
    expect(data.regimes).toHaveLength(raw.candles4h.length);
    expect(data.starts1h.every((s) => s === 0)).toBe(true);
    expect(data.candles1h).toBe(raw.candles1h);
  });

  it('marca el tramo nuevo después de un hueco en las velas de 4h', () => {
    const raw = rawFrom1h(SYMBOL, bars1h);
    const withGap = { ...raw, candles4h: raw.candles4h.filter((_, i) => i !== 10) };
    const data = assembleSymbolData(SYMBOL, withGap, fastRegimeConfig);
    expect(data.starts4h[9]).toBe(0);
    expect(data.starts4h[10]).toBe(10);
    expect(data.starts4h[11]).toBe(10);
    expect(data.regimes).toHaveLength(withGap.candles4h.length);
  });
});
