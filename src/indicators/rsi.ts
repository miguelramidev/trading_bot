// RSI con el suavizado de Wilder. Mismo largo que la entrada, NaN donde no hay datos suficientes.
import { assertPeriod, at } from './guards.js';

/** RSI a partir de las ganancias y pérdidas promedio: sin pérdidas es 100; sin ninguna de las dos (precio plano), 50. */
function toRsi(avgGain: number, avgLoss: number): number {
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

/**
 * RSI de `period`: el primero (índice `period`) usa el promedio simple de los primeros `period`
 * cambios y después `avg = (prev * (period - 1) + x) / period` para ganancias y pérdidas.
 * @returns serie alineada con `values`; NaN antes del índice `period`.
 * @throws RangeError si `period` no es un entero >= 1.
 */
export function rsi(values: readonly number[], period: number): number[] {
  assertPeriod(period);
  const out: number[] = new Array<number>(values.length).fill(NaN);
  if (values.length <= period) return out;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const change = at(values, i) - at(values, i - 1);
    if (change > 0) avgGain += change;
    else avgLoss -= change;
  }
  avgGain /= period;
  avgLoss /= period;
  out[period] = toRsi(avgGain, avgLoss);

  for (let i = period + 1; i < values.length; i++) {
    const change = at(values, i) - at(values, i - 1);
    avgGain = (avgGain * (period - 1) + Math.max(change, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-change, 0)) / period;
    out[i] = toRsi(avgGain, avgLoss);
  }
  return out;
}
