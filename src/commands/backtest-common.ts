// Piezas que comparten los lectores de argumentos de `pnpm backtest` (el clásico, el de la tendencia de 1h y el del grid de 1h): el error
// de argumentos, la lectura de una fecha AAAA-MM-DD y la validación de un par con su período. Función pura.
import { INTERVAL_MS } from '../exchange/types.js';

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

/**
 * Valida el par y el período de las corridas de un solo par sobre velas de 5m (`trend` y `grid1h`). `--to` es el día inclusivo y no pasa
 * de `nowMs` (el motor lo recorta después a la última vela de 5m de la caché); `to` sale exclusivo (ms UTC).
 * @throws BacktestArgsError (con `usage`) si el par no es uno solo en USDT, una fecha es inválida o `from` no es anterior a `to`.
 */
export function singleSymbolPeriod(
  texts: { symbol: string; from: string; to: string },
  usage: string,
  nowMs: number,
): { symbol: string; from: number; to: number } {
  const symbol = texts.symbol.toUpperCase();
  if (!/^[A-Z0-9]+USDT$/.test(symbol)) {
    throw new BacktestArgsError(`--symbol debe ser un solo par en USDT como BTCUSDT (all no vale); recibí "${texts.symbol}".\n${usage}`);
  }
  const from = dayStart('--from', texts.from, usage);
  const to = Math.min(Math.floor(nowMs / INTERVAL_MS['5m']) * INTERVAL_MS['5m'], dayStart('--to', texts.to, usage) + DAY_MS);
  if (from >= to) throw new BacktestArgsError('--from debe ser anterior a --to y a la última vela de 5m.');
  return { symbol, from, to };
}
