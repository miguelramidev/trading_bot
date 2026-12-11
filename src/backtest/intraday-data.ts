// Datos del motor intradía del backtest (TB-43, parte 6): lee de la caché local las velas de 5m, 15m, 1h y 1d, el funding y los filtros
// de un par, y los arma con los inicios de tramo de cada serie y la tendencia diaria. Es el único módulo del motor intradía que toca la
// caché (SQLite): `runTrendBacktest` recibe estos datos ya cargados. `assembleIntradayData` es pura y no usa la caché. Tiempos en ms UTC.
import type { HourlyRegimeConfig } from '../config/hourly-regime.js';
import { defaultTrendConfig, type TrendConfig } from '../config/trend.js';
import type { TrendPullbackConfig } from '../config/trend-pullback.js';
import { INTERVAL_MS, type Candle, type FundingRateRow, type SymbolFilters } from '../exchange/types.js';
import { loadCandles, seriesStats, type CandleCache, type GapRange } from '../market/candle-cache.js';
import { loadFunding, loadSymbolFilters, type FundingGap } from '../market/funding-cache.js';
import type { DailyTrendReading } from '../strategies/dca/types.js';
import { dailyReadings, FUNDING_LOOKBACK_MS } from './assemble.js';
import { segmentStarts } from './regime-timeline.js';

/** Series de velas del motor intradía. */
export type IntradayInterval = '5m' | '15m' | '1h' | '1d';

/** Lo que se lee de la caché de un par, sin procesar. */
export interface RawIntradayData {
  filters: SymbolFilters;
  /** Cuándo se bajaron los filtros del `exchangeInfo` (ms UTC). */
  filtersFetchedAt: number;
  candles5m: readonly Candle[];
  candles15m: readonly Candle[];
  candles1h: readonly Candle[];
  /** Velas diarias (día UTC), con `trend.historyDays` días antes del período. */
  candles1d: readonly Candle[];
  funding: readonly FundingRateRow[];
  candleGaps: Record<IntradayInterval, readonly GapRange[]>;
  fundingGaps: readonly FundingGap[];
  /** Fin del período realmente cargado (no incluido): `to` pedido, recortado a la última vela de 5m de la caché. */
  to: number;
}

/** Datos de un par listos para el motor intradía. Las series de 15m, 1h y 1d incluyen la historia anterior al período. */
export interface IntradayData extends RawIntradayData {
  symbol: string;
  /** Por vela, el índice donde empieza su tramo contiguo (para detectar huecos en una ventana). */
  starts15m: readonly number[];
  starts1h: readonly number[];
  starts1d: readonly number[];
  /** Una lectura de tendencia diaria por vela de 1d (la misma función que el backtest de 1h): `sin_datos` sin canal completo. */
  dailyTrends: readonly DailyTrendReading[];
}

/** Qué cargar: el par y el período `[from, to)` en ms UTC (`to` no incluido; se recorta a la última vela de 5m de la caché). */
export interface IntradayRequest {
  symbol: string;
  from: number;
  to: number;
}

/** Configuraciones que fijan cuánta historia hace falta antes de `from`. */
export interface IntradayHistoryConfigs {
  /** Sin ella (el grid de 1h), la serie de 15m se carga desde `from`: solo se usa para el cierre fuera de rango. */
  trend?: Pick<TrendPullbackConfig, 'entryWindowCandles' | 'atrPercentileDays'>;
  hourly: Pick<HourlyRegimeConfig, 'windowCandles'>;
  dailyTrend?: TrendConfig;
}

/** Inicio de cada serie: 1h `windowCandles` horas antes, 15m lo que pida la ventana o el percentil del ATR (sin tendencia, `from`), 1d `historyDays` días, funding 24 h. */
function historyStarts(from: number, configs: IntradayHistoryConfigs) {
  const { trend, hourly, dailyTrend = defaultTrendConfig } = configs;
  return {
    from1h: from - hourly.windowCandles * INTERVAL_MS['1h'],
    from15m: trend === undefined ? from : from - Math.max(trend.entryWindowCandles * INTERVAL_MS['15m'], trend.atrPercentileDays * INTERVAL_MS['1d']),
    from1d: from - dailyTrend.historyDays * INTERVAL_MS['1d'],
    fundingFrom: from - FUNDING_LOOKBACK_MS,
  };
}

/**
 * Lee de la caché todo lo que el motor intradía necesita de un par. Las velas de 5m van desde `from` hasta la última de la caché (o
 * `to`, lo que llegue primero): la fecha final es la de la última vela de 5m, como pide la hipótesis.
 * @throws MissingCandlesError, MissingFundingError o MissingFiltersError (cada uno dice qué comando correr).
 */
export function loadIntradayData(cache: CandleCache, request: IntradayRequest, configs: IntradayHistoryConfigs): IntradayData {
  const { symbol, from } = request;
  const last5m = seriesStats(cache, { symbol, interval: '5m' }).lastOpenTime;
  // Sin velas de 5m `loadCandles` lanza el error con el comando a correr, con el rango pedido.
  const to = last5m === null ? request.to : Math.min(request.to, last5m + INTERVAL_MS['5m']);
  const last = to - 1;
  const start = historyStarts(from, configs);
  const candles5m = loadCandles(cache, symbol, '5m', from, last);
  const candles15m = loadCandles(cache, symbol, '15m', start.from15m, last);
  const candles1h = loadCandles(cache, symbol, '1h', start.from1h, last);
  const candles1d = loadCandles(cache, symbol, '1d', start.from1d, last);
  const funding = loadFunding(cache, symbol, start.fundingFrom, last);
  const { filters, fetchedAt } = loadSymbolFilters(cache, symbol);
  return assembleIntradayData(
    symbol,
    {
      filters,
      filtersFetchedAt: fetchedAt,
      candles5m: candles5m.candles,
      candles15m: candles15m.candles,
      candles1h: candles1h.candles,
      candles1d: candles1d.candles,
      funding: funding.rows,
      candleGaps: { '5m': candles5m.gaps, '15m': candles15m.gaps, '1h': candles1h.gaps, '1d': candles1d.gaps },
      fundingGaps: funding.gaps,
      to,
    },
    configs.dailyTrend ?? defaultTrendConfig,
  );
}

/** Arma los inicios de tramo y la tendencia diaria de un par. Función pura (sin caché). */
export function assembleIntradayData(symbol: string, raw: RawIntradayData, dailyTrend: TrendConfig = defaultTrendConfig): IntradayData {
  const starts1d = segmentStarts(raw.candles1d, INTERVAL_MS['1d']);
  return {
    ...raw,
    symbol,
    starts15m: segmentStarts(raw.candles15m, INTERVAL_MS['15m']),
    starts1h: segmentStarts(raw.candles1h, INTERVAL_MS['1h']),
    starts1d,
    dailyTrends: dailyReadings(raw.candles1d, starts1d, dailyTrend),
  };
}
