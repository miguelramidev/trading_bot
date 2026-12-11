// Pivotes de swing confirmados (variante B de la tendencia de 1h, TB-43): función pura sobre velas cerradas.
import { at } from '../../indicators/guards.js';
import type { Side } from '../../risk/position-size.js';
import type { TrendBar } from './types.js';

/** Pivote encontrado: su precio (el `low` del mínimo o el `high` del máximo) y cuántas velas atrás de la última está. */
export interface Pivot {
  price: number;
  indexAgo: number;
}

/**
 * Último pivote de swing confirmado de la ventana: el mínimo (para un largo) o el máximo (para un corto) más reciente.
 *
 * Un mínimo de swing es una vela `p` cuyo `low` es estrictamente menor que el de las `sideCandles` velas anteriores y
 * posteriores (el máximo, igual con el `high`); los empates no son pivote. Solo valen los `p <= última − sideCandles`,
 * porque las velas de la derecha tienen que estar cerradas. Se busca hacia atrás dentro de la ventana que llega.
 * @returns el pivote, o null si no hay ninguno.
 */
export function lastConfirmedPivot(candles: readonly TrendBar[], side: Side, sideCandles: number): Pivot | null {
  const last = candles.length - 1;
  const value = (i: number): number => (side === 'long' ? at(candles, i).low : at(candles, i).high);
  const beats = (a: number, b: number): boolean => (side === 'long' ? a < b : a > b);
  for (let p = last - sideCandles; p >= sideCandles; p--) {
    let isPivot = true;
    for (let d = 1; d <= sideCandles && isPivot; d++) {
      isPivot = beats(value(p), value(p - d)) && beats(value(p), value(p + d));
    }
    if (isPivot) return { price: value(p), indexAgo: last - p };
  }
  return null;
}
