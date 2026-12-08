// EMA (media móvil exponencial). Convención de todos los indicadores: la salida tiene el mismo
// largo que la entrada y vale NaN donde todavía no hay datos suficientes.
import { assertPeriod, at } from './guards.js';

/**
 * EMA de `period` con el estándar: la primera (índice `period - 1`) es la SMA de las primeras
 * `period` entradas y después `ema = prev + 2 / (period + 1) * (x - prev)`.
 * @returns serie alineada con `values`; NaN antes del índice `period - 1`.
 * @throws RangeError si `period` no es un entero >= 1.
 */
export function ema(values: readonly number[], period: number): number[] {
  assertPeriod(period);
  const out: number[] = new Array<number>(values.length).fill(NaN);
  if (values.length < period) return out;
  const alpha = 2 / (period + 1);
  let prev = values.slice(0, period).reduce((sum, v) => sum + v, 0) / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev += alpha * (at(values, i) - prev);
    out[i] = prev;
  }
  return out;
}
