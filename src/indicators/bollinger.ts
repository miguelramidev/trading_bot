// Bandas de Bollinger con desviación estándar poblacional. Mismo largo que la entrada, NaN donde
// no hay datos suficientes.
import { assertPeriod } from './guards.js';

/** Bandas de Bollinger; las cuatro series están alineadas con la entrada. */
export interface BollingerBands {
  middle: number[];
  upper: number[];
  lower: number[];
  /** (superior - inferior) / media; NaN si la media es 0. */
  width: number[];
}

/**
 * Bollinger de `period` velas y `stdDevs` desviaciones: media simple ± `stdDevs` * desvío
 * poblacional (divide por `period`).
 * @returns series alineadas con `values`; NaN antes del índice `period - 1`.
 * @throws RangeError si `period` no es un entero >= 1 o `stdDevs` no es un número finito > 0.
 */
export function bollinger(values: readonly number[], period: number, stdDevs: number): BollingerBands {
  assertPeriod(period);
  if (!Number.isFinite(stdDevs) || stdDevs <= 0) {
    throw new RangeError(`stdDevs tiene que ser un número finito > 0 (recibido: ${stdDevs})`);
  }
  const nan = () => new Array<number>(values.length).fill(NaN);
  const bands: BollingerBands = { middle: nan(), upper: nan(), lower: nan(), width: nan() };
  for (let i = period - 1; i < values.length; i++) {
    const window = values.slice(i - period + 1, i + 1);
    const mean = window.reduce((sum, v) => sum + v, 0) / period;
    const variance = window.reduce((sum, v) => sum + (v - mean) ** 2, 0) / period;
    const offset = stdDevs * Math.sqrt(variance);
    bands.middle[i] = mean;
    bands.upper[i] = mean + offset;
    bands.lower[i] = mean - offset;
    bands.width[i] = mean === 0 ? NaN : (2 * offset) / mean;
  }
  return bands;
}
