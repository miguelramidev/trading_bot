// Datos sintéticos para probar el backtest (TB-16): arma un par con velas de 1h (tendencia alcista con retrocesos que disparan una señal
// de Futures DCA), velas de 4h agregadas de las de 1h, funding y filtros. El régimen se calcula con una configuración chica
// (EMA 5/20, calentamiento de 20 velas) para no necesitar 1000 velas. Sin red ni azar: todo sale de fórmulas.
import { parseRegimeConfig, type RegimeConfig } from '../../src/config/regime.js';
import { INTERVAL_MS, type Candle, type FundingRateRow, type SymbolFilters } from '../../src/exchange/types.js';
import { assembleSymbolData, type RawSymbolData, type SymbolData } from '../../src/backtest/data.js';

export const HOUR_MS = 3_600_000;
export const FOUR_HOURS_MS = 4 * HOUR_MS;
/** 2024-01-01T00:00:00Z. */
export const T0 = Date.UTC(2024, 0, 1);

/** Parecido a SOLUSDT, con valor mínimo de 1 USDT para que entre un plan de 20 USDT de capital. */
export const testFilters = (symbol: string): SymbolFilters => ({
  symbol,
  tickSize: 0.01,
  tickDecimals: 2,
  stepSize: 0.001,
  stepDecimals: 3,
  minQty: 0.001,
  minNotional: 1,
});

/** Régimen rápido: calentamiento de 20 velas y EMA 5/20, así 75 velas de 4h alcanzan para tener un régimen confirmado. */
export const fastRegimeConfig: RegimeConfig = parseRegimeConfig({
  emaFastPeriod: 5,
  emaSlowPeriod: 20,
  warmupCandles: 20,
  widthMedianWindow: 10,
  bollingerPeriod: 10,
});

export interface Bar {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** Un ciclo de la serie: tendencia, retroceso, vela de confirmación (acá sale la señal) y qué pasa después. */
export interface Cycle {
  /** Velas de tendencia (+0,2 por vela, con ruido de ±0,15). */
  trend: number;
  /** Velas de retroceso (−0,5 cada una). */
  pullback: number;
  /**
   * Después de la vela de confirmación: `tp` = una vela plana y otra con un pico de +5 (toca el take profit), `stop` = una plana y otra
   * con una mecha de −15 que vuelve a cerrar donde abrió (toca el stop), `flat` = 12 velas planas (la posición sigue abierta).
   */
  after: 'tp' | 'stop' | 'flat';
  wick?: number;
}

/** Serie de 1h por ciclos, empezando en `T0` a 100. La primera vela de confirmación sale en `index = trend + pullback`. */
export function cycleBars(cycles: readonly Cycle[], start = T0): Bar[] {
  const bars: Bar[] = [];
  let level = 100;
  const push = (open: number, high: number, low: number, close: number): void => {
    bars.push({ openTime: start + bars.length * HOUR_MS, open, high, low, close });
  };
  const last = (): number => bars[bars.length - 1]?.close ?? level;
  const move = (close: number, wick = 0.3): void => {
    const open = bars.length === 0 ? close : last();
    push(open, Math.max(open, close) + wick, Math.min(open, close) - wick, close);
  };
  for (const cycle of cycles) {
    for (let j = 0; j < cycle.trend; j += 1) {
      level += 0.2;
      move(level + (j % 2 === 0 ? 0.15 : -0.15));
    }
    const base = last();
    for (let j = 1; j <= cycle.pullback; j += 1) move(base - j * 0.5);
    move(last() + 0.3);
    const price = last();
    if (cycle.after === 'flat') {
      for (let j = 0; j < 12; j += 1) push(price, price + 0.1, price - 0.1, price);
    } else {
      push(price, price + 0.1, price - 0.1, price);
      if (cycle.after === 'tp') push(price, price + 5, price - 0.1, price);
      else push(price, price + 0.1, price - (cycle.wick ?? 20), price);
    }
    level = last();
  }
  return bars;
}

/** Agrega velas de 1h (desde una apertura alineada a 4 h) en velas de 4h; descarta el último bloque si queda incompleto. */
export function aggregate4h(bars: readonly Bar[]): Bar[] {
  const out: Bar[] = [];
  const first = bars[0];
  if (first === undefined) return out;
  for (let i = 0; i + 4 <= bars.length; i += 4) {
    const block = bars.slice(i, i + 4);
    const head = block[0] as Bar;
    const tail = block[3] as Bar;
    out.push({
      openTime: head.openTime,
      open: head.open,
      high: Math.max(...block.map((b) => b.high)),
      low: Math.min(...block.map((b) => b.low)),
      close: tail.close,
    });
  }
  return out;
}

export function toCandle(bar: Bar, symbol: string, interval: '1h' | '4h'): Candle {
  return {
    symbol,
    interval,
    openTime: bar.openTime,
    closeTime: bar.openTime + INTERVAL_MS[interval] - 1,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: 1,
    quoteVolume: 1,
    trades: 1,
  };
}

const DAY_MS = INTERVAL_MS['1d'];

/** Velas de 1d seguidas desde `firstDayStart` (00:00 UTC), una por cierre; el máximo y el mínimo quedan a ±0,1 del cierre. */
export function dailyCandles(symbol: string, firstDayStart: number, closes: readonly number[]): Candle[] {
  return closes.map((close, i) => ({
    symbol,
    interval: '1d',
    openTime: firstDayStart + i * DAY_MS,
    closeTime: firstDayStart + (i + 1) * DAY_MS - 1,
    open: close,
    high: close + 0.1,
    low: close - 0.1,
    close,
    volume: 1,
    quoteVolume: 1,
    trades: 1,
  }));
}

/**
 * Velas de 1d que dan tendencia diaria `alcista` en todo el escenario: cada cierre rompe el máximo de los 50 días anteriores.
 * Empieza 60 días antes del primer día de `bars1h` (para tener la lectura desde el primer día) y llega al último día con velas.
 */
export function risingDailyCandles(symbol: string, bars1h: readonly Bar[]): Candle[] {
  const first = bars1h[0];
  const last = bars1h[bars1h.length - 1];
  if (first === undefined || last === undefined) return [];
  const firstDay = Math.floor(first.openTime / DAY_MS) * DAY_MS - 60 * DAY_MS;
  const days = Math.floor((last.openTime - firstDay) / DAY_MS) + 1;
  return dailyCandles(symbol, firstDay, Array.from({ length: days }, (_, i) => 50 + i * 0.5));
}

/** Datos crudos de un par a partir de velas de 1h (las de 4h se agregan). Las de 1d, por defecto, dan tendencia diaria alcista. */
export function rawFrom1h(
  symbol: string,
  bars1h: readonly Bar[],
  funding: readonly FundingRateRow[] = [],
  candles1d: readonly Candle[] = risingDailyCandles(symbol, bars1h),
): RawSymbolData {
  return {
    filters: testFilters(symbol),
    filtersFetchedAt: T0,
    candles1h: bars1h.map((b) => toCandle(b, symbol, '1h')),
    candles4h: aggregate4h(bars1h).map((b) => toCandle(b, symbol, '4h')),
    candles1d,
    funding,
    candleGaps: { '1h': [], '4h': [], '1d': [] },
    fundingGaps: [],
  };
}

export function symbolDataFrom1h(
  symbol: string,
  bars1h: readonly Bar[],
  funding: readonly FundingRateRow[] = [],
  candles1d?: readonly Candle[],
): SymbolData {
  return assembleSymbolData(symbol, rawFrom1h(symbol, bars1h, funding, candles1d), fastRegimeConfig);
}

/** `count` velas de 1h planas (mecha de ±0,1) a continuación de `bars`, al precio de su último cierre. */
export function flatAfter(bars: readonly Bar[], count: number, wick = 0.1): Bar[] {
  const last = bars[bars.length - 1] as Bar;
  const extra = Array.from({ length: count }, (_, i) => ({
    openTime: last.openTime + (i + 1) * HOUR_MS,
    open: last.close,
    high: last.close + wick,
    low: last.close - wick,
    close: last.close,
  }));
  return [...bars, ...extra];
}

/** `count` velas de 1h que oscilan alrededor del último cierre (seno de `amplitude` y `period` velas, mecha de ±0,2): régimen lateral. */
export function waveAfter(bars: readonly Bar[], count: number, amplitude = 1, period = 10): Bar[] {
  const last = bars[bars.length - 1] as Bar;
  const extra: Bar[] = [];
  let previous = last.close;
  for (let i = 1; i <= count; i += 1) {
    const close = last.close + amplitude * Math.sin((2 * Math.PI * i) / period);
    extra.push({
      openTime: last.openTime + i * HOUR_MS,
      open: previous,
      high: Math.max(previous, close) + 0.2,
      low: Math.min(previous, close) - 0.2,
      close,
    });
    previous = close;
  }
  return [...bars, ...extra];
}
