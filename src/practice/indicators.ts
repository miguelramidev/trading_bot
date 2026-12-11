// Indicadores del panel de práctica (TB-46): el valor de cada vela es el que la estrategia de tendencia de 1h ve en esa vela, con las
// mismas funciones (`readHourlyTrend`, `rsi`, `atr`, `ema`), las mismas configuraciones por defecto y la misma ventana fija que termina en ella
// (regla 7). Funciones puras sobre `IntradayData` (solo velas, sin caché ni reloj); el único estado es una memoria por datos, que no cambia el resultado.
import type { IntradayData } from '../backtest/intraday-data.js';
import { defaultHourlyRegimeConfig } from '../config/hourly-regime.js';
import { defaultTrendPullbackConfig } from '../config/trend-pullback.js';
import { INTERVAL_MS, type Candle } from '../exchange/types.js';
import { atr, ema, rsi } from '../indicators/index.js';
import { at } from '../indicators/guards.js';
import { readHourlyTrend, type HourlyTrendReading } from '../regime/hourly.js';

/** Indicadores de una vela por clave; `null` si la ventana no está completa, cruza un hueco o el valor no es finito. */
export type Indicators = Record<string, number | null>;

/** Lee los indicadores de la vela que está en el índice `index` de `data.candles15m` o de `data.candles1h`. */
export interface IndicatorReader {
  /** 15m: `rsi`, `atr`, `emaFast`, `emaSlow` (de 15m) y `hourlyEmaFast`, `hourlyEmaSlow`, `hourlyAdx` (la lectura de 1h que usa la decisión en esa vela). */
  bar15m(index: number): Indicators;
  /** 1h: `emaFast`, `emaSlow`, `adx`. */
  bar1h(index: number): Indicators;
}

/** Períodos y niveles de los indicadores, para que el cliente rotule y dibuje las líneas de nivel sin repetir números. */
export interface IndicatorSettings {
  emaFastPeriod: number;
  emaSlowPeriod: number;
  adxPeriod: number;
  adxTrendMin: number;
  adxRangeMax: number;
  rsiPeriod: number;
  rsiLongLevel: number;
  rsiShortLevel: number;
  atrPeriod: number;
}

const HOUR_MS = INTERVAL_MS['1h'];
const BAR_MS = INTERVAL_MS['15m'];
const hourly = defaultHourlyRegimeConfig;
const trend = defaultTrendPullbackConfig;

/**
 * Velas de historia que hacen falta antes de una vela para que todos sus indicadores tengan valor: la ventana de 1h de `readHourlyTrend`
 * y, en 15m, la mayor entre la de RSI/ATR de la estrategia y la de las EMA (la misma cantidad que la de 1h).
 */
export const WARMUP_CANDLES = {
  '15m': Math.max(trend.entryWindowCandles, hourly.windowCandles),
  '1h': hourly.windowCandles,
} as const;

/** Períodos y niveles de los indicadores, sacados de las mismas configuraciones que usa la estrategia. */
export function indicatorSettings(): IndicatorSettings {
  return {
    emaFastPeriod: hourly.emaFastPeriod,
    emaSlowPeriod: hourly.emaSlowPeriod,
    adxPeriod: hourly.adxPeriod,
    adxTrendMin: hourly.adxTrendMin,
    adxRangeMax: hourly.adxRangeMax,
    rsiPeriod: trend.rsiPeriod,
    rsiLongLevel: trend.rsiLongLevel,
    rsiShortLevel: trend.rsiShortLevel,
    atrPeriod: trend.atrPeriod,
  };
}

/** Índice de la primera vela con `openTime >= openTime` (el largo de la serie si no hay). La serie viene ordenada por `openTime`. */
export function lowerBound(series: readonly Pick<Candle, 'openTime'>[], openTime: number): number {
  let lo = 0;
  let hi = series.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (at(series, mid).openTime < openTime) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Índice de la vela con exactamente ese `openTime`, o `null` si no existe (hueco o fuera de la serie). */
export function indexOfOpenTime(series: readonly Pick<Candle, 'openTime'>[], openTime: number): number | null {
  const index = lowerBound(series, openTime);
  return index < series.length && at(series, index).openTime === openTime ? index : null;
}

/** Las `size` velas que terminan en `i`, o `null` si no hay tantas o el tramo contiguo es más corto (hueco dentro de la ventana). */
function windowEndingAt(series: readonly Candle[], starts: readonly number[], i: number, size: number): Candle[] | null {
  const from = i - size + 1;
  if (from < 0 || at(starts, i) > from) return null;
  return series.slice(from, i + 1);
}

/** El valor, o `null` si no es un número finito. */
function finiteOrNull(value: number): number | null {
  return Number.isFinite(value) ? value : null;
}

const NO_HOURLY: Indicators = { emaFast: null, emaSlow: null, adx: null };

/** Lectura de 1h de la ventana de `hourly.windowCandles` velas que termina en `i`, o `null` si es insuficiente. */
function readHourlyAt(data: IntradayData, i: number): HourlyTrendReading | null {
  const window = windowEndingAt(data.candles1h, data.starts1h, i, WARMUP_CANDLES['1h']);
  if (window === null) return null;
  const reading = readHourlyTrend(window, hourly);
  return 'insufficient' in reading ? null : reading;
}

/** RSI y ATR de 15m sobre la ventana fija de la estrategia (`entryWindowCandles`) y EMA de 15m sobre la ventana de 1h (`windowCandles`). */
function readIndicators15m(data: IntradayData, j: number): Pick<Indicators, 'rsi' | 'atr' | 'emaFast' | 'emaSlow'> {
  const entry = windowEndingAt(data.candles15m, data.starts15m, j, trend.entryWindowCandles);
  const chart = windowEndingAt(data.candles15m, data.starts15m, j, WARMUP_CANDLES['15m']);
  const closes = chart?.map((bar) => bar.close);
  return {
    rsi: entry === null ? null : finiteOrNull(at(rsi(entry.map((bar) => bar.close), trend.rsiPeriod), entry.length - 1)),
    atr: entry === null ? null : finiteOrNull(at(atr(entry, trend.atrPeriod), entry.length - 1)),
    emaFast: closes === undefined ? null : finiteOrNull(at(ema(closes, hourly.emaFastPeriod), closes.length - 1)),
    emaSlow: closes === undefined ? null : finiteOrNull(at(ema(closes, hourly.emaSlowPeriod), closes.length - 1)),
  };
}

function buildReader(data: IntradayData): IndicatorReader {
  const memo1h = new Map<number, Indicators>();
  const memo15m = new Map<number, Indicators>();

  const bar1h = (index: number): Indicators => {
    const cached = memo1h.get(index);
    if (cached !== undefined) return { ...cached };
    const reading = readHourlyAt(data, index);
    const value: Indicators = reading === null ? NO_HOURLY : { emaFast: reading.emaFast, emaSlow: reading.emaSlow, adx: reading.adx };
    memo1h.set(index, value);
    return { ...value };
  };

  const bar15m = (index: number): Indicators => {
    const cached = memo15m.get(index);
    if (cached !== undefined) return { ...cached };
    const closedAt = at(data.candles15m, index).openTime + BAR_MS;
    // La lectura de 1h que usa la decisión en este cierre de 15m es la de la última vela de 1h cerrada (la que termina en la última hora completa).
    const hourIndex = indexOfOpenTime(data.candles1h, Math.floor(closedAt / HOUR_MS) * HOUR_MS - HOUR_MS);
    const h = hourIndex === null ? NO_HOURLY : bar1h(hourIndex);
    const value: Indicators = { ...readIndicators15m(data, index), hourlyEmaFast: h.emaFast ?? null, hourlyEmaSlow: h.emaSlow ?? null, hourlyAdx: h.adx ?? null };
    memo15m.set(index, value);
    return { ...value };
  };

  return { bar15m, bar1h };
}

const readers = new WeakMap<IntradayData, IndicatorReader>();

/**
 * Lector de indicadores de unos datos. Se guarda uno por `IntradayData` (los datos no cambian mientras corre el servidor), así cada
 * lectura de 1h se calcula una sola vez. El resultado de cada vela no depende de la memoria ni de las velas posteriores.
 */
export function indicatorReader(data: IntradayData): IndicatorReader {
  const known = readers.get(data);
  if (known !== undefined) return known;
  const created = buildReader(data);
  readers.set(data, created);
  return created;
}
