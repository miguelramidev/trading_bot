// Redondeo a un paso (tickSize / stepSize) con enteros, para evitar errores de coma flotante.

const EPSILON = 1e-9;

/** Redondea a 8 decimales (limpia el ruido de coma flotante en montos). */
export function clean(value: number, decimals = 8): number {
  return Number(value.toFixed(decimals));
}

/** Redondea `value` a un múltiplo de `step` (con `decimals` decimales): hacia arriba, abajo o al más cercano. */
export function snap(value: number, step: number, decimals: number, direction: 'up' | 'down' | 'nearest'): number {
  const units = Math.round(step * 10 ** decimals);
  const ratio = (value * 10 ** decimals) / units;
  let count: number;
  if (direction === 'up') count = Math.ceil(ratio - EPSILON);
  else if (direction === 'down') count = Math.floor(ratio + EPSILON);
  else count = Math.round(ratio);
  return clean((count * units) / 10 ** decimals, decimals);
}
