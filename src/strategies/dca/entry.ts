// Detección de la entrada en retroceso del Futures DCA, sobre velas de 1h cerradas (docs/strategy.md, sección 3).
import { atr, ema, rsi } from '../../indicators/index.js';
import { at } from '../../indicators/guards.js';
import type { DcaConfig } from '../../config/dca.js';
import type { Side } from '../../risk/position-size.js';
import type { DcaBar } from './types.js';

/** Valores de la vela de confirmación cuando hay entrada. */
export interface PullbackEntry {
  emaFast: number;
  emaSlow: number;
  rsi: number;
  atr: number;
}

/** Entrada encontrada, sin entrada, o datos que no alcanzan (algún indicador es NaN). */
export type PullbackResult = { found: true; entry: PullbackEntry } | { found: false; missingData: boolean };

/**
 * Busca el retroceso a favor de la tendencia en la última vela de 1h (la de confirmación):
 * - alguna de las últimas `touchLookbackCandles` velas toca la zona entre EMA rápida y EMA lenta;
 * - RSI de la última vela dentro del rango del lado (long 40-50, short 50-60, inclusive);
 * - la última vela cierra al alza (long) o a la baja (short).
 * Función pura: usa solo velas hasta la última.
 */
export function detectPullback(side: Side, candles: readonly DcaBar[], config: DcaConfig): PullbackResult {
  if (candles.length === 0) return { found: false, missingData: true };
  const closes = candles.map((bar) => bar.close);
  const emaFast = ema(closes, config.emaFastPeriod);
  const emaSlow = ema(closes, config.emaSlowPeriod);
  const rsiSeries = rsi(closes, config.rsiPeriod);
  const atrSeries = atr(candles, config.atrPeriod);

  const last = candles.length - 1;
  const lastBar = at(candles, last);
  const values = {
    emaFast: at(emaFast, last),
    emaSlow: at(emaSlow, last),
    rsi: at(rsiSeries, last),
    atr: at(atrSeries, last),
  };
  if (Object.values(values).some(Number.isNaN)) return { found: false, missingData: true };

  const confirmed = side === 'long' ? lastBar.close > lastBar.open : lastBar.close < lastBar.open;
  const [rsiMin, rsiMax] =
    side === 'long' ? [config.rsiLongMin, config.rsiLongMax] : [config.rsiShortMin, config.rsiShortMax];
  const rsiOk = values.rsi >= rsiMin && values.rsi <= rsiMax;

  let touched = false;
  for (let i = Math.max(0, last - config.touchLookbackCandles + 1); i <= last; i++) {
    const bar = at(candles, i);
    const fast = at(emaFast, i);
    const slow = at(emaSlow, i);
    if (Number.isNaN(fast) || Number.isNaN(slow)) continue;
    if (bar.low <= Math.max(fast, slow) && bar.high >= Math.min(fast, slow)) touched = true;
  }

  return confirmed && rsiOk && touched ? { found: true, entry: values } : { found: false, missingData: false };
}
