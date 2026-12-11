// Argumentos de `pnpm backtest --strategy trend` (tendencia de 1h, TB-43): un par, una variante de stop y el período. Función pura: el reloj
// entra por parámetro. Las opciones de las otras estrategias, `--mode` y `--capital` dan error: la corrida es siempre continua y compuesta.
import { parseArgs } from 'node:util';
import { BacktestArgsError, DAY_MS, dayStart } from './backtest-common.js';
import { INTERVAL_MS } from '../exchange/types.js';

/** Texto de ayuda de `pnpm backtest --strategy trend`. */
export const TREND_USAGE = [
  'Uso: pnpm backtest --strategy trend --symbol <PAR> --trend-variant <a|b> --from <AAAA-MM-DD> --to <AAAA-MM-DD>',
  '  --trend-variant a usa el stop por ATR y b el stop por swing confirmado; cada una es una variante del protocolo (se cuenta aparte).',
  '  --symbol es un solo par en USDT (all no vale). --to es inclusivo y se recorta a la última vela de 5m de la caché.',
  '  No admite --mode, --capital ni las opciones del DCA, el Grid y el breakout: la corrida es continua y con capital compuesto.',
].join('\n');

/** Opciones de las otras estrategias (y `--mode`, `--capital`), que con `trend` dan error. */
const FOREIGN_FLAGS = ['mode', 'capital', 'dca-tp', 'dca-orders', 'dca-min-stop', 'daily-filter', 'grid-range', 'breakout-timeframe'] as const;

/** Pedido de backtest de la tendencia de 1h ya validado. `to` es exclusivo (ms UTC); las fechas originales quedan en `command`. */
export interface TrendBacktestRequest {
  symbol: string;
  from: number;
  to: number;
  /** `a` es `atr` y `b` es `swing` (`trend.stopMode`). */
  stop: 'atr' | 'swing';
  command: { strategy: 'trend'; symbol: string; from: string; to: string; trendVariant: 'a' | 'b' };
}

function required(value: string | undefined, flag: string): string {
  if (value === undefined) throw new BacktestArgsError(`Falta ${flag}.\n${TREND_USAGE}`);
  return value;
}

/**
 * Convierte los argumentos de `--strategy trend` en un pedido. `--to` es el día inclusivo y no pasa de `nowMs` (el motor lo recorta
 * después a la última vela de 5m de la caché).
 * @throws BacktestArgsError si falta una opción, hay un valor inválido, una opción desconocida o de otra estrategia, `--symbol all`,
 *   o `from` no es anterior a `to`.
 */
export function parseTrendBacktestArgs(argv: readonly string[], nowMs: number): TrendBacktestRequest {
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
        'trend-variant': { type: 'string' },
        mode: { type: 'string' },
        capital: { type: 'string' },
        'dca-tp': { type: 'string' },
        'dca-orders': { type: 'string' },
        'dca-min-stop': { type: 'string' },
        'daily-filter': { type: 'string' },
        'grid-range': { type: 'string' },
        'breakout-timeframe': { type: 'string' },
      },
    }));
  } catch (error) {
    throw new BacktestArgsError(`${error instanceof Error ? error.message : String(error)}\n${TREND_USAGE}`);
  }
  const foreign = FOREIGN_FLAGS.filter((flag) => values[flag] !== undefined);
  if (foreign.length > 0) {
    throw new BacktestArgsError(`${foreign.map((f) => `--${f}`).join(', ')} no se usa con --strategy trend.\n${TREND_USAGE}`);
  }
  const symbolText = required(values.symbol, '--symbol');
  const variant = required(values['trend-variant'], '--trend-variant');
  const fromText = required(values.from, '--from');
  const toText = required(values.to, '--to');
  const symbol = symbolText.toUpperCase();
  if (!/^[A-Z0-9]+USDT$/.test(symbol)) {
    throw new BacktestArgsError(`--symbol debe ser un solo par en USDT como BTCUSDT (all no vale); recibí "${symbolText}".\n${TREND_USAGE}`);
  }
  if (variant !== 'a' && variant !== 'b') {
    throw new BacktestArgsError(`--trend-variant debe ser a o b; recibí "${variant}".\n${TREND_USAGE}`);
  }
  const from = dayStart('--from', fromText, TREND_USAGE);
  const to = Math.min(Math.floor(nowMs / INTERVAL_MS['5m']) * INTERVAL_MS['5m'], dayStart('--to', toText, TREND_USAGE) + DAY_MS);
  if (from >= to) throw new BacktestArgsError('--from debe ser anterior a --to y a la última vela de 5m.');
  return {
    symbol,
    from,
    to,
    stop: variant === 'a' ? 'atr' : 'swing',
    command: { strategy: 'trend', symbol: symbolText, from: fromText, to: toText, trendVariant: variant },
  };
}
