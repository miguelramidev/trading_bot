// Régimen de 1h por ADX y dirección por EMAs (TB-40/TB-43): función pura, sin red, base, reloj ni logs.
// Lee solo la última vela de una ventana fija de velas de 1h cerradas; quien la usa comprueba que sea la última cerrada en "ahora".
import { defaultHourlyRegimeConfig, type HourlyRegimeConfig } from '../config/hourly-regime.js';
import { INTERVAL_MS } from '../exchange/types.js';
import { adx, ema, type HlcBar } from '../indicators/index.js';
import { at } from '../indicators/guards.js';

/** Régimen de 1h: ADX ≥ `adxTrendMin` tendencia, ADX < `adxRangeMax` grid, entre los dos ninguno. */
export type HourlyRegime = 'tendencia' | 'grid' | 'ninguno';

/** Dirección: alcista si EMA50 > EMA200 y cierre > EMA200; bajista al revés; si no (incluye igualdades), ninguna. */
export type HourlyDirection = 'alcista' | 'bajista' | 'ninguna';

/** Vela de 1h mínima (compatible con `Candle`). `openTime` es la apertura, en ms UTC. */
export interface HourlyBar extends HlcBar {
  openTime: number;
}

/** Lectura de la última vela de la ventana. */
export interface HourlyTrendReading {
  /** Cierre exacto de la vela de 1h leída (`openTime` + 1 h), ms UTC. */
  closedAt: number;
  close: number;
  adx: number;
  emaFast: number;
  emaSlow: number;
  regime: HourlyRegime;
  direction: HourlyDirection;
}

/** Tolerancia al comparar el ADX con sus niveles: un valor que matemáticamente es 25 cuenta como 25 (mismo criterio que `RSI_LEVEL_EPSILON`). */
const ADX_LEVEL_EPSILON = 1e-9;

const HOUR_MS = INTERVAL_MS['1h'];

/** Vela válida: valores finitos, `low <= close <= high`, alineada a la hora. */
function isValidBar(bar: HourlyBar): boolean {
  const finite = [bar.openTime, bar.high, bar.low, bar.close].every(Number.isFinite);
  return finite && bar.high >= bar.low && bar.close <= bar.high && bar.close >= bar.low && bar.openTime % HOUR_MS === 0;
}

/** Régimen según el ADX (una igualdad con `adxTrendMin` es tendencia; con `adxRangeMax`, ninguno). */
function regimeOf(adxValue: number, config: HourlyRegimeConfig): HourlyRegime {
  if (adxValue >= config.adxTrendMin - ADX_LEVEL_EPSILON) return 'tendencia';
  if (adxValue < config.adxRangeMax - ADX_LEVEL_EPSILON) return 'grid';
  return 'ninguno';
}

/** Dirección según las EMAs y el cierre; las igualdades dan `ninguna`. */
function directionOf(close: number, emaFast: number, emaSlow: number): HourlyDirection {
  if (emaFast > emaSlow && close > emaSlow) return 'alcista';
  if (emaFast < emaSlow && close < emaSlow) return 'bajista';
  return 'ninguna';
}

/**
 * Lectura de la última vela de la ventana (velas de 1h cerradas, seguidas y alineadas a la hora; la última es la leída).
 * Usa solo las últimas `windowCandles`, así el resultado no depende de cuánta historia reciba quien llama.
 * No sabe qué es "ahora": quien la usa comprueba que `closedAt` sea el de la última vela de 1h cerrada.
 * @returns la lectura, o `{ insufficient: true }` si hay menos velas que `windowCandles`, alguna vela es inválida o no están
 *   seguidas, o algún indicador no es finito.
 */
export function readHourlyTrend(
  candles1h: readonly HourlyBar[],
  config: HourlyRegimeConfig = defaultHourlyRegimeConfig,
): HourlyTrendReading | { insufficient: true } {
  if (candles1h.length < config.windowCandles) return { insufficient: true };
  const bars = candles1h.slice(-config.windowCandles);
  const contiguous = bars.every((bar, i) => isValidBar(bar) && (i === 0 || bar.openTime - at(bars, i - 1).openTime === HOUR_MS));
  if (!contiguous) return { insufficient: true };

  const closes = bars.map((bar) => bar.close);
  const last = bars.length - 1;
  const close = at(closes, last);
  const emaFast = at(ema(closes, config.emaFastPeriod), last);
  const emaSlow = at(ema(closes, config.emaSlowPeriod), last);
  const adxValue = at(adx(bars, config.adxPeriod), last);
  if (![close, emaFast, emaSlow, adxValue].every(Number.isFinite)) return { insufficient: true };

  return {
    closedAt: at(bars, last).openTime + HOUR_MS,
    close,
    adx: adxValue,
    emaFast,
    emaSlow,
    regime: regimeOf(adxValue, config),
    direction: directionOf(close, emaFast, emaSlow),
  };
}
