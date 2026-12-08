// Helpers compartidos por los indicadores: chequeo de parámetros y lectura de arrays con índice seguro.

/**
 * Lee `arr[i]` y lanza si el índice está fuera de rango, para no forzar el tipo con un cast.
 * @throws RangeError si `i` no existe en `arr`.
 */
export function at<T>(arr: readonly T[], i: number): T {
  const value = arr[i];
  if (value === undefined) throw new RangeError(`índice ${i} fuera de rango (largo ${arr.length})`);
  return value;
}

/** @throws RangeError si `period` no es un entero >= 1. */
export function assertPeriod(period: number, name = 'period'): void {
  if (!Number.isInteger(period) || period < 1) {
    throw new RangeError(`${name} tiene que ser un entero >= 1 (recibido: ${period})`);
  }
}
