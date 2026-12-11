// Argumentos de `pnpm candles:sync`: los lee con node:util parseArgs y los convierte en un SyncRequest. Función pura:
// el reloj entra por parámetro y los errores salen como CandlesSyncArgsError con un mensaje en español.
import { parseArgs } from 'node:util';
import { INTERVALS, type Interval } from '../exchange/types.js';
import type { SyncRequest } from '../market/candle-sync.js';

/** Argumento inválido o faltante; el mensaje está pensado para mostrarse tal cual al usuario. */
export class CandlesSyncArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CandlesSyncArgsError';
  }
}

/** Texto de ayuda para acompañar un error de argumentos. */
export const CANDLES_SYNC_USAGE =
  'Uso: pnpm candles:sync --from <AAAA-MM-DD> [--to <AAAA-MM-DD>] [--symbol <PAR>]... [--interval <5m|15m|1h|4h|1d>]...';

/** Texto de ayuda de `pnpm funding:sync` (no acepta `--interval`). */
export const FUNDING_SYNC_USAGE = 'Uso: pnpm funding:sync --from <AAAA-MM-DD> [--to <AAAA-MM-DD>] [--symbol <PAR>]...';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Valores por defecto de los argumentos opcionales. */
export interface CandlesSyncDefaults {
  symbols: readonly string[];
  intervals: readonly Interval[];
  /** Fecha mínima de `--from` (AAAA-MM-DD, UTC); sin ella no se limita. */
  earliestFrom?: string;
}

/** Inicio (00:00 UTC, en ms) de una fecha AAAA-MM-DD válida; falla si no existe (por ejemplo 2026-02-30). */
function dayStart(flag: string, text: string): number {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== text) {
    throw new CandlesSyncArgsError(`${flag} debe ser una fecha AAAA-MM-DD válida (UTC); recibí "${text}".`);
  }
  return ms;
}

function parseInterval(text: string): Interval {
  const found = INTERVALS.find((i) => i === text);
  if (found === undefined) {
    throw new CandlesSyncArgsError(`--interval debe ser uno de ${INTERVALS.join(', ')}; recibí "${text}".`);
  }
  return found;
}

function parseSymbol(text: string): string {
  const symbol = text.toUpperCase();
  if (!/^[A-Z0-9]+USDT$/.test(symbol)) {
    throw new CandlesSyncArgsError(`--symbol debe ser un par en USDT como SOLUSDT; recibí "${text}".`);
  }
  return symbol;
}

/**
 * Convierte los argumentos de la línea de comandos en un pedido de sync. `--to` es el día inclusivo (hasta 23:59:59.999 UTC)
 * y nunca pasa de `nowMs`; sin `--to`, el final es `nowMs`.
 * Con `allowInterval: false` (`funding:sync`) `--interval` es una opción desconocida y el uso que se muestra es el de funding.
 * @throws CandlesSyncArgsError si falta `--from`, hay un valor inválido, una opción desconocida o `from` no es anterior a `to`.
 */
export function parseCandlesSyncArgs(
  argv: readonly string[],
  defaults: CandlesSyncDefaults,
  nowMs: number,
  options: { allowInterval?: boolean } = {},
): SyncRequest {
  const allowInterval = options.allowInterval ?? true;
  const usage = allowInterval ? CANDLES_SYNC_USAGE : FUNDING_SYNC_USAGE;
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        from: { type: 'string' },
        to: { type: 'string' },
        symbol: { type: 'string', multiple: true },
        interval: { type: 'string', multiple: true },
      },
    }));
  } catch (error) {
    throw new CandlesSyncArgsError(`${error instanceof Error ? error.message : String(error)}\n${usage}`);
  }
  if (!allowInterval && values.interval !== undefined) {
    throw new CandlesSyncArgsError(`Opción desconocida: --interval.\n${usage}`);
  }
  if (values.from === undefined) {
    throw new CandlesSyncArgsError(`Falta --from.\n${usage}`);
  }
  const from = dayStart('--from', values.from);
  if (defaults.earliestFrom !== undefined && from < dayStart('earliestFrom', defaults.earliestFrom)) {
    throw new CandlesSyncArgsError(`--from no puede ser anterior a ${defaults.earliestFrom} (lanzamiento de los futuros USDⓈ-M); recibí "${values.from}".`);
  }
  const to = values.to === undefined ? nowMs : Math.min(nowMs, dayStart('--to', values.to) + DAY_MS - 1);
  if (from >= to) {
    throw new CandlesSyncArgsError('--from debe ser anterior a --to y a la fecha de hoy (UTC).');
  }
  const symbols = values.symbol === undefined ? defaults.symbols : [...new Set(values.symbol.map(parseSymbol))];
  const intervals = values.interval === undefined ? defaults.intervals : [...new Set(values.interval.map(parseInterval))];
  return { symbols, intervals, from, to };
}
