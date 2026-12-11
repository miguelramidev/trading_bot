// Argumentos de `pnpm backtest`: los lee con node:util parseArgs y los convierte en un BacktestRequest. Función pura: el reloj entra
// por parámetro y los errores salen como BacktestArgsError con un mensaje en español y el uso.
import { parseArgs } from 'node:util';
import { defaultBreakoutConfig, parseBreakoutConfig, type BreakoutConfig } from '../config/breakout.js';
import { parseDcaConfig } from '../config/dca.js';
import { defaultGridConfig, parseGridConfig } from '../config/grid.js';
import { enabledStrategies } from '../config/strategies.js';
import { INTERVAL_MS } from '../exchange/types.js';
import { BacktestArgsError, DAY_MS, dayStart as dayStartOf } from './backtest-common.js';
import { parseGridHourlyBacktestArgs, type GridHourlyBacktestRequest } from './backtest-grid1h-args.js';
import { parseTrendBacktestArgs, type TrendBacktestRequest } from './backtest-trend-args.js';

export { BacktestArgsError };

/** Texto de ayuda de `pnpm backtest`. */
export const BACKTEST_USAGE = [
  'Uso: pnpm backtest --strategy <grid|dca|breakout|all> --symbol <PAR|all> --from <AAAA-MM-DD> --to <AAAA-MM-DD>',
  '                    [--mode study|single] [--dca-tp <fracción>] [--dca-orders <n|min-max>]\n                    [--dca-min-stop <fracción>] [--daily-filter on|off] [--grid-range <30-50>] [--capital fixed|ladder]\n                    [--breakout-timeframe 4h|1d]',
  '  --strategy all corre las estrategias habilitadas (hoy solo DCA: el Grid está en pausa, TB-28, y el breakout archivado, TB-34); --strategy grid y --strategy breakout las corren igual.',
  '  --breakout-timeframe elige la temporalidad del breakout (por defecto la de la config); vale en study y en single y es la variante que se prueba.',
  '  --mode study (por defecto): estudio completo (optimización 70% / validación 30%).',
  '  --mode single: una sola corrida; admite --dca-tp, --dca-orders, --dca-min-stop, --daily-filter, --grid-range y --capital. Con study dan error.',
  '  --dca-orders <n> fija la cantidad exacta de órdenes DCA (1 a 5; Binance no acepta 0); <min>-<max> (por ejemplo 2-5) fija el rango del que elige el asesor.',
  '  --dca-min-stop es la distancia mínima del stop a la entrada del DCA (por defecto la de la config); --daily-filter on|off (por defecto on) prende o apaga el',
  '  filtro de tendencia diaria del DCA. Sin estas opciones corre la config actual: es otra variante del protocolo.',
  '  --to es inclusivo y no pasa de la última vela de 4h cerrada.',
  'Tendencia de 1h (TB-43): pnpm backtest --strategy trend --symbol <PAR> --trend-variant <a|b> --from <AAAA-MM-DD> --to <AAAA-MM-DD>; no admite las otras opciones, y `all` no la incluye.',
  'Grid de 1h (TB-44): pnpm backtest --strategy grid1h --symbol <PAR> --grid-window <24|48> --from <AAAA-MM-DD> --to <AAAA-MM-DD>; no admite las otras opciones, y `all` no la incluye.',
].join('\n');

/** Pedido de backtest ya validado. `to` es exclusivo (ms UTC); las fechas originales quedan en `command` para el JSON. */
export interface BacktestRequest {
  strategies: ('grid' | 'dca' | 'breakout')[];
  /** Pares pedidos; con `--symbol all`, los de `symbols` por defecto. */
  symbols: string[];
  from: number;
  to: number;
  mode: 'study' | 'single';
  /** Solo en `single`; sin `--dca-tp` queda `undefined` y se usa el de la config. */
  dcaTakeProfitPct?: number;
  /** Solo en `single`; mínimo y máximo de órdenes DCA (`--dca-orders 1` da 1 y 1; `2-5` da 2 y 5). Sin la opción queda `undefined`. */
  dcaOrders?: { min: number; max: number };
  /** Solo en `single`; distancia mínima del stop del DCA (fracción). */
  dcaMinStopPct?: number;
  /** Solo en `single`; `false` con `--daily-filter off`. */
  dailyTrendFilter?: boolean;
  gridRangeCandles?: number;
  /** Temporalidad del breakout (`--breakout-timeframe`; vale en study y en single). Sin la opción queda `undefined`. */
  breakoutTimeframe?: BreakoutConfig['timeframe'];
  /** Solo en `single` (por defecto `fixed`). */
  capital: 'fixed' | 'ladder';
  command: { strategy: string; symbol: string; from: string; to: string; mode: 'study' | 'single'; capital?: string };
}

function dayStart(flag: string, text: string): number {
  return dayStartOf(flag, text, BACKTEST_USAGE);
}

function required(value: string | undefined, flag: string): string {
  if (value === undefined) throw new BacktestArgsError(`Falta ${flag}.\n${BACKTEST_USAGE}`);
  return value;
}

/** `all` deja afuera el Grid pausado (TB-28) y el breakout archivado (TB-34); pedirlos por nombre sigue valiendo. */
function parseStrategies(text: string, gridEnabled: boolean, breakoutEnabled: boolean): BacktestRequest['strategies'] {
  if (text === 'grid' || text === 'dca' || text === 'breakout') return [text];
  if (text === 'all') return enabledStrategies(gridEnabled, breakoutEnabled);
  throw new BacktestArgsError(`--strategy debe ser grid, dca, breakout o all; recibí "${text}".\n${BACKTEST_USAGE}`);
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

/** `--dca-orders`: un entero `n` (mínimo = máximo = n) o un rango `min-max`; los límites son los de `src/config/dca.ts`. */
function parseOrders(text: string): { min: number; max: number } {
  const range = /^(\d+)-(\d+)$/.exec(text.trim());
  const min = parseNumber('--dca-orders', range?.[1] ?? text);
  const max = parseNumber('--dca-orders', range?.[2] ?? text);
  if (min < 1 || max < 1) {
    throw new BacktestArgsError(`--dca-orders: Binance exige al menos una orden DCA (el bot no acepta 0); recibí "${text}".\n${BACKTEST_USAGE}`);
  }
  try {
    parseDcaConfig({ minDcaOrders: min, maxDcaOrders: max });
  } catch (error) {
    throw new BacktestArgsError(`--dca-orders inválido: ${error instanceof Error ? error.message : String(error)}\n${BACKTEST_USAGE}`);
  }
  return { min, max };
}

/** Pedido ya validado de `pnpm backtest`: el de la tendencia de 1h (`--strategy trend`) o el del grid de 1h (`--strategy grid1h`), cada uno con su lector, o el clásico. */
export type BacktestCommand =
  | { kind: 'trend'; request: TrendBacktestRequest }
  | { kind: 'grid1h'; request: GridHourlyBacktestRequest }
  | { kind: 'classic'; request: BacktestRequest };

/** Deriva `--strategy trend` y `--strategy grid1h` hacia sus lectores; cualquier otra estrategia va a `parseBacktestArgs`. */
export function parseBacktestCommand(argv: readonly string[], defaultSymbols: readonly string[], nowMs: number): BacktestCommand {
  const { values } = parseArgs({
    args: [...argv],
    strict: false,
    allowPositionals: true,
    options: { strategy: { type: 'string' }, 'trend-variant': { type: 'string' }, 'grid-window': { type: 'string' } },
  });
  if (values['trend-variant'] !== undefined && values.strategy !== 'trend') {
    throw new BacktestArgsError(`--trend-variant solo se usa con --strategy trend.\n${BACKTEST_USAGE}`);
  }
  if (values['grid-window'] !== undefined && values.strategy !== 'grid1h') {
    throw new BacktestArgsError(`--grid-window solo se usa con --strategy grid1h.\n${BACKTEST_USAGE}`);
  }
  if (values.strategy === 'grid1h') return { kind: 'grid1h', request: parseGridHourlyBacktestArgs(argv, nowMs) };
  if (values.strategy === 'trend') return { kind: 'trend', request: parseTrendBacktestArgs(argv, nowMs) };
  return { kind: 'classic', request: parseBacktestArgs(argv, defaultSymbols, nowMs) };
}

/**
 * Convierte los argumentos de la línea de comandos en un pedido de backtest. `--to` es el día inclusivo y nunca pasa de la última vela
 * de 4h cerrada antes de `nowMs`.
 * `gridEnabled` y `breakoutEnabled` (por defecto los de la config) deciden si `all` incluye el Grid y el breakout.
 * @throws BacktestArgsError si falta una opción obligatoria, hay un valor inválido, una opción desconocida, `--dca-tp`, `--dca-orders`,
 *   `--dca-min-stop`, `--daily-filter`, `--grid-range` o `--capital` con el modo `study`, o `from` no es anterior a `to`.
 */
export function parseBacktestArgs(
  argv: readonly string[],
  defaultSymbols: readonly string[],
  nowMs: number,
  gridEnabled: boolean = defaultGridConfig.enabled,
  breakoutEnabled: boolean = defaultBreakoutConfig.enabled,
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
        'dca-orders': { type: 'string' },
        'dca-min-stop': { type: 'string' },
        'daily-filter': { type: 'string' },
        'grid-range': { type: 'string' },
        capital: { type: 'string' },
        'breakout-timeframe': { type: 'string' },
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
  const singleOnly = (['dca-tp', 'dca-orders', 'dca-min-stop', 'daily-filter', 'grid-range', 'capital'] as const).filter((flag) => values[flag] !== undefined);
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

  const strategies = parseStrategies(strategy, gridEnabled, breakoutEnabled);
  if (values['grid-range'] !== undefined && !strategies.includes('grid')) {
    throw new BacktestArgsError(`--grid-range solo se usa si el Grid está entre las estrategias (--strategy grid, o all con el Grid habilitado).\n${BACKTEST_USAGE}`);
  }
  const dcaOnly = (['dca-orders', 'dca-min-stop', 'daily-filter'] as const).filter((flag) => values[flag] !== undefined);
  if (dcaOnly.length > 0 && !strategies.includes('dca')) {
    throw new BacktestArgsError(`${dcaOnly.map((f) => `--${f}`).join(', ')} solo se usa si el DCA está entre las estrategias (--strategy dca o all).\n${BACKTEST_USAGE}`);
  }
  const breakoutTimeframe = values['breakout-timeframe'];
  if (breakoutTimeframe !== undefined && !strategies.includes('breakout')) {
    throw new BacktestArgsError(`--breakout-timeframe solo se usa si el breakout está entre las estrategias (--strategy breakout, o all con el breakout habilitado).\n${BACKTEST_USAGE}`);
  }
  if (breakoutTimeframe !== undefined && breakoutTimeframe !== '4h' && breakoutTimeframe !== '1d') {
    throw new BacktestArgsError(`--breakout-timeframe debe ser 4h o 1d; recibí "${breakoutTimeframe}".\n${BACKTEST_USAGE}`);
  }
  const dailyFilter = values['daily-filter'];
  if (dailyFilter !== undefined && dailyFilter !== 'on' && dailyFilter !== 'off') {
    throw new BacktestArgsError(`--daily-filter debe ser on u off; recibí "${dailyFilter}".\n${BACKTEST_USAGE}`);
  }
  const dcaTp = values['dca-tp'];
  const dcaOrders = values['dca-orders'];
  const dcaMinStop = values['dca-min-stop'];
  const gridRange = values['grid-range'];
  const capital = values.capital ?? 'fixed';
  return {
    strategies,
    symbols: parseSymbols(symbol, defaultSymbols),
    from,
    to,
    mode,
    ...(dcaTp === undefined ? {} : { dcaTakeProfitPct: validated('--dca-tp', dcaTp, (v) => parseDcaConfig({ takeProfitPct: v })) }),
    ...(dcaOrders === undefined ? {} : { dcaOrders: parseOrders(dcaOrders) }),
    ...(dcaMinStop === undefined ? {} : { dcaMinStopPct: validated('--dca-min-stop', dcaMinStop, (v) => parseDcaConfig({ minStopDistancePct: v })) }),
    ...(dailyFilter === undefined ? {} : { dailyTrendFilter: dailyFilter === 'on' }),
    ...(gridRange === undefined ? {} : { gridRangeCandles: validated('--grid-range', gridRange, (v) => parseGridConfig({ rangeCandles: v })) }),
    ...(breakoutTimeframe === undefined ? {} : { breakoutTimeframe: parseBreakoutConfig({ timeframe: breakoutTimeframe }).timeframe }),
    capital,
    command: { strategy, symbol, from: fromText, to: toText, mode, ...(mode === 'single' ? { capital } : {}) },
  };
}
