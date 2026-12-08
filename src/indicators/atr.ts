// ATR (rango verdadero promedio) con el suavizado de Wilder, y el tipo mínimo de vela que usan
// los indicadores. Mismo largo que la entrada, NaN donde no hay datos suficientes.
import { assertPeriod, at } from './guards.js';

/** Mínimo de una vela para los indicadores; es estructuralmente compatible con cualquier vela con estos campos. */
export interface HlcBar {
  high: number;
  low: number;
  close: number;
}

/** Rango verdadero de la vela `i` (la primera usa solo high - low). */
export function trueRange(bars: readonly HlcBar[], i: number): number {
  const bar = at(bars, i);
  const range = bar.high - bar.low;
  if (i === 0) return range;
  const prevClose = at(bars, i - 1).close;
  return Math.max(range, Math.abs(bar.high - prevClose), Math.abs(bar.low - prevClose));
}

/**
 * ATR de `period`: la primera (índice `period - 1`) es el promedio de los primeros `period`
 * rangos verdaderos y después `atr = (prev * (period - 1) + tr) / period` (Wilder).
 * @returns serie alineada con `bars`; NaN antes del índice `period - 1`.
 * @throws RangeError si `period` no es un entero >= 1.
 */
export function atr(bars: readonly HlcBar[], period: number): number[] {
  assertPeriod(period);
  const out: number[] = new Array<number>(bars.length).fill(NaN);
  if (bars.length < period) return out;
  let prev = 0;
  for (let i = 0; i < period; i++) prev += trueRange(bars, i);
  prev /= period;
  out[period - 1] = prev;
  for (let i = period; i < bars.length; i++) {
    prev = (prev * (period - 1) + trueRange(bars, i)) / period;
    out[i] = prev;
  }
  return out;
}
