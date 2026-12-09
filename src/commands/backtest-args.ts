// Argumentos de `pnpm backtest`: los lee con node:util parseArgs y los convierte en un BacktestRequest. Función pura: el reloj entra
// por parámetro y los errores salen como BacktestArgsError con un mensaje en español y el uso.
import { parseArgs } from 'node:util';
import { parseDcaConfig } from '../config/dca.js';
import { defaultGridConfig, parseGridConfig } from '../config/grid.js';
import { INTERVAL_MS } from '../exchange/types.js';

/** Argumento inválido o faltante; el mensaje está pensado para mostrarse tal cual al usuario. */
export class BacktestArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BacktestArgsError';
  }
}

/** Texto de ayuda de `pnpm backtest`. */
export const BACKTEST_USAGE = [
  'Uso: pnpm backtest --strategy <grid|dca|all> --symbol <PAR|all> --from <AAAA-MM-DD> --to <AAAA-MM-DD>',
  '                    [--mode study|single] [--dca-tp <fracción>] [--grid-range <30-50>] [--capital fixed|ladder]',
  '  --strategy all corre las estrategias habilitadas (hoy solo DCA: el Grid está en pausa, TB-28); --strategy grid lo corre igual.',
  '  --mode study (por defecto): estudio completo (optimización 70% / validación 30%).',
  '  --mode single: una sola corrida; admite --dca-tp, --grid-range y --capital. Con study dan error.',
  '  --to es inclusivo y no pasa de la última vela de 4h cerrada.',
].join('\n');

const DAY_MS = 24 * 60 * 60 * 1000;

/** Pedido de backtest ya validado. `to` es exclusivo (ms UTC); las fechas originales quedan en `command` para el JSON. */
export interface BacktestRequest {
  strategies: ('grid' | 'dca')[];
  /** Pares pedidos; con `--symbol all`, los de `symbols` por defecto. */
  symbols: string[];
  from: number;
  to: number;
  mode: 'study' | 'single';
  /** Solo en `single`; sin `--dca-tp` queda `undefined` y se usa el de la config. */
  dcaTakeProfitPct?: number;
  gridRangeCandles?: number;
  /** Solo en `single` (por defecto `fixed`). */
  capital: 'fixed' | 'ladder';
  command: { strategy: string; symbol: string; from: string; to: string; mode: 'study' | 'single'; capital?: string };
}

function dayStart(flag: string, text: string): number {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== text) {
    throw new BacktestArgsError(`${flag} debe ser una fecha AAAA-MM-DD válida (UTC); recibí "${text}".\n${BACKTEST_USAGE}`);
  }
  return ms;
}

function required(value: string | undefined, flag: string): string {
  if (value === undefined) throw new BacktestArgsError(`Falta ${flag}.\n${BACKTEST_USAGE}`);
  return value;
}

/** `all` deja afuera el Grid mientras esté pausado (TB-28); pedirlo con `--strategy grid` sigue valiendo. */
function parseStrategies(text: string, gridEnabled: boolean): ('grid' | 'dca')[] {
  if (text === 'grid' || text === 'dca') return [text];
  if (text === 'all') return gridEnabled ? ['grid', 'dca'] : ['dca'];
  throw new BacktestArgsError(`--strategy debe ser grid, dca o all; recibí "${text}".\n${BACKTEST_USAGE}`);
}

function parseSymbols(text: string, defaults: readonly string[]): string[] {
  if (text === 'all') return [...defaults];
  const symbol = text.toUpperCase();
  if (!/^[A-Z0-9]+USDT$/.test(symbol)) {
    throw new BacktestArgsError(`--symbol debe ser un par en USDT como SOLUSDT o all; recibí "${text}".\n${BACKTEST_USAGE}`);
  }
  return [symbol];
}

function parseNumber(flag: string, text: string): number {
  const value = text.trim() === '' ? Number.NaN : Number(text);
  if (!Number.isFinite(value)) throw new BacktestArgsError(`${flag} debe ser un número; recibí "${text}".\n${BACKTEST_USAGE}`);
  return value;
}

/** Valida un parámetro con el parser de su config (los mismos límites que en vivo) y devuelve el valor. */
function validated(flag: string, text: string, check: (value: number) => void): number {
  const value = parseNumber(flag, text);
  try {
    check(value);
  } catch (error) {
    throw new BacktestArgsError(`${flag} inválido: ${error instanceof Error ? error.message : String(error)}\n${BACKTEST_USAGE}`);
  }
  return value;
}

/**
 * Convierte los argumentos de la línea de comandos en un pedido de backtest. `--to` es el día inclusivo y nunca pasa de la última vela
 * de 4h cerrada antes de `nowMs`.
 * `gridEnabled` (por defecto el de la config) decide si `all` incluye el Grid.
 * @throws BacktestArgsError si falta una opción obligatoria, hay un valor inválido, una opción desconocida, `--dca-tp`, `--grid-range`
 *   o `--capital` con el modo `study`, o `from` no es anterior a `to`.
 */
export function parseBacktestArgs(
  argv: readonly string[],
  defaultSymbols: readonly string[],
  nowMs: number,
  gridEnabled: boolean = defaultGridConfig.enabled,
): BacktestRequest {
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
        mode: { type: 'string' },
        'dca-tp': { type: 'string' },
        'grid-range': { type: 'string' },
        capital: { type: 'string' },
      },
    }));
  } catch (error) {
    throw new BacktestArgsError(`${error instanceof Error ? error.message : String(error)}\n${BACKTEST_USAGE}`);
  }
  const strategy = required(values.strategy, '--strategy');
  const symbol = required(values.symbol, '--symbol');
  const fromText = required(values.from, '--from');
  const toText = required(values.to, '--to');
  const mode = values.mode ?? 'study';
  if (mode !== 'study' && mode !== 'single') {
    throw new BacktestArgsError(`--mode debe ser study o single; recibí "${mode}".\n${BACKTEST_USAGE}`);
  }
  const singleOnly = (['dca-tp', 'grid-range', 'capital'] as const).filter((flag) => values[flag] !== undefined);
  if (mode === 'study' && singleOnly.length > 0) {
    throw new BacktestArgsError(`${singleOnly.map((f) => `--${f}`).join(', ')} solo se usa con --mode single.\n${BACKTEST_USAGE}`);
  }
  if (values.capital !== undefined && values.capital !== 'fixed' && values.capital !== 'ladder') {
    throw new BacktestArgsError(`--capital debe ser fixed o ladder; recibí "${values.capital}".\n${BACKTEST_USAGE}`);
  }

  const from = dayStart('--from', fromText);
  const lastClosed4h = Math.floor(nowMs / INTERVAL_MS['4h']) * INTERVAL_MS['4h'];
  const to = Math.min(lastClosed4h, dayStart('--to', toText) + DAY_MS);
  if (from >= to) throw new BacktestArgsError('--from debe ser anterior a --to y a la última vela de 4h cerrada.');

  const strategies = parseStrategies(strategy, gridEnabled);
  if (values['grid-range'] !== undefined && !strategies.includes('grid')) {
    throw new BacktestArgsError(`--grid-range solo se usa si el Grid está entre las estrategias (--strategy grid, o all con el Grid habilitado).\n${BACKTEST_USAGE}`);
  }
  const dcaTp = values['dca-tp'];
  const gridRange = values['grid-range'];
  const capital = values.capital ?? 'fixed';
  return {
    strategies,
    symbols: parseSymbols(symbol, defaultSymbols),
    from,
    to,
    mode,
    ...(dcaTp === undefined ? {} : { dcaTakeProfitPct: validated('--dca-tp', dcaTp, (v) => parseDcaConfig({ takeProfitPct: v })) }),
    ...(gridRange === undefined ? {} : { gridRangeCandles: validated('--grid-range', gridRange, (v) => parseGridConfig({ rangeCandles: v })) }),
    capital,
    command: { strategy, symbol, from: fromText, to: toText, mode, ...(mode === 'single' ? { capital } : {}) },
  };
}
