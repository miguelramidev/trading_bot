// Datos del backtest (TB-16): lee de la caché local las velas de 1h, 4h y 1d, el funding y los filtros de cada par, y los arma con
// `assemble.ts` (de donde reexporta los tipos y `assembleSymbolData`). Es el único módulo del backtest que toca la caché (SQLite); el
// motor recibe estos datos ya cargados y no lee nada más. Tiempos en ms UTC.
import { defaultMarketConfig } from '../config/market.js';
import { defaultRegimeConfig, type RegimeConfig } from '../config/regime.js';
import { defaultTrendConfig, type TrendConfig } from '../config/trend.js';
import { loadCandles, type CandleCache } from '../market/candle-cache.js';
import { loadFunding, loadSymbolFilters } from '../market/funding-cache.js';
import { assembleSymbolData, historyRange, type BacktestData, type RawSymbolData, type SymbolData } from './assemble.js';

export { assembleSymbolData, historyRange, FUNDING_LOOKBACK_MS } from './assemble.js';
export type { BacktestData, HistoryRange, RawSymbolData, SymbolData } from './assemble.js';

/** Qué cargar: los pares y el período `[from, to)` en ms UTC (`to` no incluido). */
export interface DataRequest {
  symbols: readonly string[];
  from: number;
  to: number;
}

/**
 * Lee de la caché todo lo que el backtest necesita de un par: velas desde `from − historyCandles` velas de 4h (la misma historia que
 * carga el bot en vivo), velas de 1d desde `from − historyDays` días, funding desde `from − 24 h` y los filtros guardados.
 * @throws MissingCandlesError, MissingFundingError o MissingFiltersError (cada uno dice qué comando correr).
 */
function readSymbol(cache: CandleCache, symbol: string, request: DataRequest, historyCandles: number, historyDays: number): RawSymbolData {
  const range = historyRange(request.from, request.to, historyCandles, historyDays);
  const candles1h = loadCandles(cache, symbol, '1h', range.candlesFrom, range.last);
  const candles4h = loadCandles(cache, symbol, '4h', range.candlesFrom, range.last);
  const candles1d = loadCandles(cache, symbol, '1d', range.candles1dFrom, range.last);
  const funding = loadFunding(cache, symbol, range.fundingFrom, range.last);
  const { filters, fetchedAt } = loadSymbolFilters(cache, symbol);
  return {
    filters,
    filtersFetchedAt: fetchedAt,
    candles1h: candles1h.candles,
    candles4h: candles4h.candles,
    candles1d: candles1d.candles,
    funding: funding.rows,
    candleGaps: { '1h': candles1h.gaps, '4h': candles4h.gaps, '1d': candles1d.gaps },
    fundingGaps: funding.gaps,
  };
}

/** Carga los datos de todos los pares pedidos. Los pares comparten el período y se leen uno por uno. */
export function loadBacktestData(
  cache: CandleCache,
  request: DataRequest,
  options: { regimeConfig?: RegimeConfig; historyCandles?: number; trendConfig?: TrendConfig } = {},
): BacktestData {
  const { regimeConfig = defaultRegimeConfig, historyCandles = defaultMarketConfig.historyCandles, trendConfig = defaultTrendConfig } = options;
  const data: Record<string, SymbolData> = {};
  for (const symbol of request.symbols) {
    data[symbol] = assembleSymbolData(symbol, readSymbol(cache, symbol, request, historyCandles, trendConfig.historyDays), regimeConfig, trendConfig);
  }
  return data;
}
