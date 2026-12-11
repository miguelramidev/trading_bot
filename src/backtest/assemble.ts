// Armado de los datos del backtest (TB-16, TB-35): los tipos de los datos crudos y listos para el motor, la fórmula de la historia que
// hace falta antes del período y `assembleSymbolData` (línea de régimen, tendencia diaria y tramos). Función pura y sin importar la
// caché SQLite: el backtest (que lee de la caché) y el modo papel (que recibe velas en vivo) comparten este armado. Tiempos en ms UTC.
import { defaultRegimeConfig, type RegimeConfig } from '../config/regime.js';
import { defaultTrendConfig, type TrendConfig } from '../config/trend.js';
import { INTERVAL_MS, type Candle, type FundingRateRow, type SymbolFilters } from '../exchange/types.js';
import type { GapRange } from '../market/candle-cache.js';
import type { FundingGap } from '../market/funding-cache.js';
import { dailyTrendSeries } from '../regime/daily-trend.js';
import type { RegimeReading } from '../regime/detector.js';
import type { DailyTrendReading } from '../strategies/dca/types.js';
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
  /**
   * Una lectura de tendencia diaria por vela de 1d (alineada con `candles1d`), calculada una vez por par. La lectura de la vela `i` vale
   * desde que `i` cierra. Es `sin_datos` mientras la vela no tenga `donchianPeriod + 1` días seguidos hacia atrás (inicio de la serie
   * o reinicio por un hueco); la serie de `dailyTrendSeries` ahí diría `ninguna`, y se distingue de "no hubo ruptura".
   */
  dailyTrends: readonly DailyTrendReading[];
}

/** Datos de todos los pares, por símbolo. */
export type BacktestData = Readonly<Record<string, SymbolData>>;

/** Desde cuándo hay que tener cada serie para que el período `[from, to)` se calcule igual en el backtest y en vivo. */
export interface HistoryRange {
  /** Inicio de las velas de 1h y de 4h: `from − historyCandles` velas de 4h. */
  candlesFrom: number;
  /** Inicio de las velas de 1d: `from − historyDays` días. */
  candles1dFrom: number;
  /** Inicio del funding: `from − 24 h`. */
  fundingFrom: number;
  /** Última milisegundo incluido (`to − 1`). */
  last: number;
}

/** Fechas de la historia de un período: una sola fuente para la caché del backtest y la carga en vivo. */
export function historyRange(from: number, to: number, historyCandles: number, historyDays: number): HistoryRange {
  return {
    candlesFrom: from - historyCandles * INTERVAL_MS['4h'],
    candles1dFrom: from - historyDays * INTERVAL_MS['1d'],
    fundingFrom: from - FUNDING_LOOKBACK_MS,
    last: to - 1,
  };
}

/** Lectura de tendencia diaria de cada vela de 1d (la usa también el motor intradía); `sin_datos` donde `dailyTrendSeries` aún no tiene canal completo. */
export function dailyReadings(candles1d: readonly Candle[], starts1d: readonly number[], trendConfig: TrendConfig): DailyTrendReading[] {
  return dailyTrendSeries(candles1d, trendConfig).map((trend, i) => {
    const contiguous = i - (starts1d[i] ?? 0) + 1;
    return contiguous <= trendConfig.donchianPeriod ? 'sin_datos' : trend;
  });
}

/** Calcula la línea de régimen, la de tendencia diaria y los inicios de tramo de un par. Función pura. */
export function assembleSymbolData(
  symbol: string,
  raw: RawSymbolData,
  regimeConfig: RegimeConfig = defaultRegimeConfig,
  trendConfig: TrendConfig = defaultTrendConfig,
): SymbolData {
  const starts1d = segmentStarts(raw.candles1d, INTERVAL_MS['1d']);
  return {
    ...raw,
    symbol,
    regimes: buildRegimeTimeline(raw.candles4h, regimeConfig),
    starts1h: segmentStarts(raw.candles1h, INTERVAL_MS['1h']),
    starts4h: segmentStarts(raw.candles4h, INTERVAL_MS['4h']),
    starts1d,
    dailyTrends: dailyReadings(raw.candles1d, starts1d, trendConfig),
  };
}
