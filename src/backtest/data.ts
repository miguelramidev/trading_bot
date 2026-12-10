// Datos del backtest (TB-16): lee de la caché local las velas de 1h, 4h y 1d, el funding y los filtros de cada par, y arma la línea de
// régimen. Es el único módulo del backtest que toca la caché (SQLite); el motor recibe estos datos ya cargados y no lee nada más.
// Tiempos en ms UTC.
import { defaultMarketConfig } from '../config/market.js';
import { defaultRegimeConfig, type RegimeConfig } from '../config/regime.js';
import { defaultTrendConfig, type TrendConfig } from '../config/trend.js';
import { INTERVAL_MS, type Candle, type FundingRateRow, type SymbolFilters } from '../exchange/types.js';
import { loadCandles, type CandleCache, type GapRange } from '../market/candle-cache.js';
import { loadFunding, loadSymbolFilters, type FundingGap } from '../market/funding-cache.js';
import type { RegimeReading } from '../regime/detector.js';
import { buildRegimeTimeline, segmentStarts } from './regime-timeline.js';

/** Historia de funding antes de `from`: la decisión en la primera vela necesita la última tasa liquidada (el cobro más largo es de 8 h; 24 h son tres cobros). */
export const FUNDING_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** Lo que se lee de la caché de un par, sin procesar. */
export interface RawSymbolData {
  filters: SymbolFilters;
  /** Cuándo se bajaron los filtros del `exchangeInfo` (ms UTC). */
  filtersFetchedAt: number;
  candles1h: readonly Candle[];
  candles4h: readonly Candle[];
  /** Velas diarias (día UTC) para el filtro de tendencia diaria; incluyen `historyDays` días antes del período. */
  candles1d: readonly Candle[];
  funding: readonly FundingRateRow[];
  candleGaps: { '1h': readonly GapRange[]; '4h': readonly GapRange[]; '1d': readonly GapRange[] };
  fundingGaps: readonly FundingGap[];
}

/** Datos de un par listos para el motor. Los arreglos de velas incluyen la historia anterior al período. */
export interface SymbolData extends RawSymbolData {
  symbol: string;
  /** Una lectura de régimen por vela de 4h (alineada con `candles4h`). */
  regimes: readonly RegimeReading[];
  /** Por vela, el índice donde empieza su tramo contiguo (para detectar huecos en una ventana). */
  starts1h: readonly number[];
  starts4h: readonly number[];
  starts1d: readonly number[];
}

/** Datos de todos los pares, por símbolo. */
export type BacktestData = Readonly<Record<string, SymbolData>>;

/** Qué cargar: los pares y el período `[from, to)` en ms UTC (`to` no incluido). */
export interface DataRequest {
  symbols: readonly string[];
  from: number;
  to: number;
}

/** Calcula la línea de régimen y los inicios de tramo de un par. Función pura. */
export function assembleSymbolData(symbol: string, raw: RawSymbolData, regimeConfig: RegimeConfig = defaultRegimeConfig): SymbolData {
  return {
    ...raw,
    symbol,
    regimes: buildRegimeTimeline(raw.candles4h, regimeConfig),
    starts1h: segmentStarts(raw.candles1h, INTERVAL_MS['1h']),
    starts4h: segmentStarts(raw.candles4h, INTERVAL_MS['4h']),
    starts1d: segmentStarts(raw.candles1d, INTERVAL_MS['1d']),
  };
}

/**
 * Lee de la caché todo lo que el backtest necesita de un par: velas desde `from − historyCandles` velas de 4h (la misma historia que
 * carga el bot en vivo), velas de 1d desde `from − historyDays` días, funding desde `from − 24 h` y los filtros guardados.
 * @throws MissingCandlesError, MissingFundingError o MissingFiltersError (cada uno dice qué comando correr).
 */
function readSymbol(cache: CandleCache, symbol: string, request: DataRequest, historyCandles: number, historyDays: number): RawSymbolData {
  const historyFrom = request.from - historyCandles * INTERVAL_MS['4h'];
  const historyFrom1d = request.from - historyDays * INTERVAL_MS['1d'];
  const last = request.to - 1;
  const candles1h = loadCandles(cache, symbol, '1h', historyFrom, last);
  const candles4h = loadCandles(cache, symbol, '4h', historyFrom, last);
  const candles1d = loadCandles(cache, symbol, '1d', historyFrom1d, last);
  const funding = loadFunding(cache, symbol, request.from - FUNDING_LOOKBACK_MS, last);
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
    data[symbol] = assembleSymbolData(symbol, readSymbol(cache, symbol, request, historyCandles, trendConfig.historyDays), regimeConfig);
  }
  return data;
}
