// Argumentos de `pnpm backtest --strategy grid1h` (grid de 1h, TB-44): un par, la ventana del rango (24 o 48 velas de 1h) y el período.
// Función pura: el reloj entra por parámetro. Las opciones de las otras estrategias, `--mode` y `--capital` dan error: la corrida es
// siempre continua y con capital compuesto.
import { parseArgs } from 'node:util';
import { BacktestArgsError, singleSymbolPeriod } from './backtest-common.js';

/** Texto de ayuda de `pnpm backtest --strategy grid1h`. */
export const GRID1H_USAGE = [
  'Uso: pnpm backtest --strategy grid1h --symbol <PAR> --grid-window <24|48> --from <AAAA-MM-DD> --to <AAAA-MM-DD>',
  '  --grid-window es el rango del grid en velas de 1h (24 o 48); cada una es una variante del protocolo (se cuenta aparte).',
  '  --symbol es un solo par en USDT (all no vale). --to es inclusivo y se recorta a la última vela de 5m de la caché.',
  '  No admite --mode, --capital, --trend-variant ni las opciones del DCA, el Grid de 4h (--grid-range incluida) y el breakout: la corrida es continua y con capital compuesto.',
].join('\n');

/** Opciones de las otras estrategias (y `--mode`, `--capital`), que con `grid1h` dan error. */
const FOREIGN_FLAGS = ['mode', 'capital', 'trend-variant', 'dca-tp', 'dca-orders', 'dca-min-stop', 'daily-filter', 'grid-range', 'breakout-timeframe'] as const;

/** Pedido de backtest del grid de 1h ya validado. `to` es exclusivo (ms UTC); las fechas originales quedan en `command`. */
export interface GridHourlyBacktestRequest {
  symbol: string;
  from: number;
  to: number;
  /** Velas de 1h del rango (`gridHourly.rangeCandles`). */
  windowHours: 24 | 48;
  command: { strategy: 'grid1h'; symbol: string; from: string; to: string; gridWindow: 24 | 48 };
}

function required(value: string | undefined, flag: string): string {
  if (value === undefined) throw new BacktestArgsError(`Falta ${flag}.\n${GRID1H_USAGE}`);
  return value;
}

/**
 * Convierte los argumentos de `--strategy grid1h` en un pedido. `--to` es el día inclusivo y no pasa de `nowMs` (el motor lo recorta
 * después a la última vela de 5m de la caché).
 * @throws BacktestArgsError si falta una opción, hay un valor inválido, una opción desconocida o de otra estrategia, `--symbol all`,
 *   `--grid-window` distinto de 24 o 48, o `from` no es anterior a `to`.
 */
export function parseGridHourlyBacktestArgs(argv: readonly string[], nowMs: number): GridHourlyBacktestRequest {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        strategy: { type: 'string' },
        symbol: { type: 'string' },
        from: { type: 'string' },
        to: { type: 'string' },
        'grid-window': { type: 'string' },
        mode: { type: 'string' },
        capital: { type: 'string' },
        'trend-variant': { type: 'string' },
        'dca-tp': { type: 'string' },
        'dca-orders': { type: 'string' },
        'dca-min-stop': { type: 'string' },
        'daily-filter': { type: 'string' },
        'grid-range': { type: 'string' },
        'breakout-timeframe': { type: 'string' },
      },
    }));
  } catch (error) {
    throw new BacktestArgsError(`${error instanceof Error ? error.message : String(error)}\n${GRID1H_USAGE}`);
  }
  const foreign = FOREIGN_FLAGS.filter((flag) => values[flag] !== undefined);
  if (foreign.length > 0) {
    throw new BacktestArgsError(`${foreign.map((f) => `--${f}`).join(', ')} no se usa con --strategy grid1h.\n${GRID1H_USAGE}`);
  }
  const symbolText = required(values.symbol, '--symbol');
  const windowText = required(values['grid-window'], '--grid-window');
  const fromText = required(values.from, '--from');
  const toText = required(values.to, '--to');
  if (windowText !== '24' && windowText !== '48') {
    throw new BacktestArgsError(`--grid-window debe ser 24 o 48; recibí "${windowText}".\n${GRID1H_USAGE}`);
  }
  const windowHours = windowText === '24' ? 24 : 48;
  const { symbol, from, to } = singleSymbolPeriod({ symbol: symbolText, from: fromText, to: toText }, GRID1H_USAGE, nowMs);
  return { symbol, from, to, windowHours, command: { strategy: 'grid1h', symbol: symbolText, from: fromText, to: toText, gridWindow: windowHours } };
}
