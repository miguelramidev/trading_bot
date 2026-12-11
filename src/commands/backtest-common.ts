// Piezas que comparten los lectores de argumentos de `pnpm backtest` (el clásico y el de la tendencia de 1h): el error de argumentos
// y la lectura de una fecha AAAA-MM-DD. Sin dependencias.

/** Argumento inválido o faltante; el mensaje está pensado para mostrarse tal cual al usuario. */
export class BacktestArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BacktestArgsError';
  }
}

/** Un día en milisegundos. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/** Convierte `AAAA-MM-DD` (UTC) en ms a las 00:00; con otra cosa lanza el error con el uso. */
export function dayStart(flag: string, text: string, usage: string): number {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== text) {
    throw new BacktestArgsError(`${flag} debe ser una fecha AAAA-MM-DD válida (UTC); recibí "${text}".\n${usage}`);
  }
  return ms;
}
