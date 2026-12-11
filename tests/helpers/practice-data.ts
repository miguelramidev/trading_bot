// Datos sintéticos para probar el panel de práctica (TB-46): una serie de velas de 15m armada con una caminata determinista (tendencia con
// retrocesos y ruido con semilla), de la que salen las de 1h agregadas (coherentes entre sí), con huecos opcionales. Sin red ni caché;
// el `IntradayData` sale de `assembleIntradayData`. Cada llamada devuelve un objeto nuevo (los indicadores guardan memoria por objeto).
import { assembleIntradayData, type IntradayData, type RawIntradayData } from '../../src/backtest/intraday-data.js';
import { parsePracticeConfig, type PracticeConfig } from '../../src/config/practice.js';
import { INTERVAL_MS, type Candle } from '../../src/exchange/types.js';
import { T0, testFilters } from './backtest-scenarios.js';

export { T0 };
export const SYMBOL = 'BTCUSDT';
export const M15 = INTERVAL_MS['15m'];
export const HOUR = INTERVAL_MS['1h'];
export const DAY = INTERVAL_MS['1d'];

/** Azar determinista (mulberry32): mismo `seed`, misma secuencia, números en [0, 1). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rango `[from, to)` de `openTime` (ms UTC) cuyas velas de 15m no existen. */
export interface GapSpec {
  from: number;
  to: number;
}

export interface PracticeDataOptions {
  /** Días de velas de 15m desde `T0` (por defecto 90). */
  days?: number;
  seed?: number;
  /** Velas de 15m que faltan. Las de 1h que quedan incompletas también faltan, salvo con `keepHourly`. */
  gaps?: readonly GapSpec[];
  /** Arma las de 1h con todas las de 15m, antes de quitar los huecos (un hueco solo en 15m). */
  keepHourly?: boolean;
}

function candle(interval: '15m' | '1h', openTime: number, open: number, high: number, low: number, close: number): Candle {
  const ms = INTERVAL_MS[interval];
  return { symbol: SYMBOL, interval, openTime, closeTime: openTime + ms - 1, open, high, low, close, volume: 1, quoteVolume: close, trades: 1 };
}

/** Caminata de 15m desde `T0`: deriva al alza, ondas de unas 55 h y ruido, con precios al tick (0,01) y OHLC coherente. */
function walk15m(bars: number, seed: number): Candle[] {
  const random = seededRandom(seed);
  const out: Candle[] = [];
  let previous = 40_000;
  for (let k = 0; k < bars; k++) {
    const target = 40_000 + 2.5 * k + 700 * Math.sin(k / 35) + (random() - 0.5) * 120;
    const close = Math.round(target * 100) / 100;
    const high = Math.round((Math.max(previous, close) + random() * 25) * 100) / 100;
    const low = Math.round((Math.min(previous, close) - random() * 25) * 100) / 100;
    out.push(candle('15m', T0 + k * M15, previous, high, low, close));
    previous = close;
  }
  return out;
}

/** Velas de 1h de los grupos completos de 4 velas de 15m alineados a la hora. */
function aggregateHourly(candles15m: readonly Candle[]): Candle[] {
  const groups = new Map<number, Candle[]>();
  for (const bar of candles15m) {
    const bucket = Math.floor(bar.openTime / HOUR) * HOUR;
    groups.set(bucket, [...(groups.get(bucket) ?? []), bar]);
  }
  const out: Candle[] = [];
  for (const [openTime, group] of groups) {
    const first = group[0];
    const last = group[group.length - 1];
    if (first === undefined || last === undefined || group.length !== HOUR / M15) continue;
    out.push(candle('1h', openTime, first.open, Math.max(...group.map((c) => c.high)), Math.min(...group.map((c) => c.low)), last.close));
  }
  return out;
}

/** Datos crudos del escenario (para armar variantes, por ejemplo con precios distintos después de un instante). */
export function practiceRaw(options: PracticeDataOptions = {}): RawIntradayData {
  const { days = 90, seed = 1, gaps = [], keepHourly = false } = options;
  const full = walk15m(Math.round((days * DAY) / M15), seed);
  const inGap = (bar: Candle): boolean => gaps.some((gap) => bar.openTime >= gap.from && bar.openTime < gap.to);
  const candles15m = full.filter((bar) => !inGap(bar));
  const candles1h = aggregateHourly(keepHourly ? full : candles15m);
  return {
    filters: testFilters(SYMBOL),
    filtersFetchedAt: T0,
    candles5m: [],
    candles15m,
    candles1h,
    candles1d: [],
    funding: [],
    candleGaps: { '5m': [], '15m': [], '1h': [], '1d': [] },
    fundingGaps: [],
    to: T0 + days * DAY,
  };
}

/** Datos listos para el panel. */
export function practiceData(options: PracticeDataOptions = {}): IntradayData {
  return assembleIntradayData(SYMBOL, practiceRaw(options));
}

/** Los mismos datos, pero con los precios de toda vela que cierra después de `cursorTime` reemplazados por otros al azar (un objeto nuevo). */
export function withFutureScrambled(data: IntradayData, cursorTime: number, seed: number): IntradayData {
  const random = seededRandom(seed);
  const scramble = (bar: Candle): Candle => {
    if (bar.openTime + INTERVAL_MS[bar.interval as '15m' | '1h'] <= cursorTime) return bar;
    const open = 1_000 + random() * 90_000;
    const close = 1_000 + random() * 90_000;
    return { ...bar, open, close, high: Math.max(open, close) + random() * 500, low: Math.min(open, close) - random() * 500 };
  };
  const { symbol, starts15m, starts1h, starts1d, dailyTrends, ...raw } = data;
  void symbol;
  void starts15m;
  void starts1h;
  void starts1d;
  void dailyTrends;
  return assembleIntradayData(data.symbol, { ...raw, candles15m: data.candles15m.map(scramble), candles1h: data.candles1h.map(scramble) });
}

/** Configuración del panel para los datos sintéticos: sin historia previa a `T0`, recorrido corto y 3 días de historia visible. */
export function practiceConfig(overrides: Record<string, unknown> = {}): PracticeConfig {
  return parsePracticeConfig({ rangeFrom: '2024-01-01', minRunwayDays: 10, initialHistoryDays: 3, ...overrides });
}
