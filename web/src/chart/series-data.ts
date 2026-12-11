// Datos de las series de los gráficos del panel de práctica (TB-46): pasa las velas del contrato a los puntos que dibuja Lightweight Charts.
// Puro (sin lienzo): se prueba sin navegador. También lleva el índice de la hora de cada vela (`m`), de donde salen el eje y la mira.
import type { CandlestickData, LineData, UTCTimestamp, WhitespaceData } from 'lightweight-charts';
import type { Bar15m, Bar1h } from '../../../src/practice/contract';
import { clock, clockFromMinute } from '../format/session-time';

/** Punto de una línea: con valor, o vacío (`{ time }`) si el indicador todavía no tiene ventana completa. */
export type LinePoint = LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>;

/** Todas las series de las velas de 15m: velas, EMA rápida y lenta, y RSI. */
export interface Series15m {
  readonly candles: CandlestickData<UTCTimestamp>[];
  readonly emaFast: LinePoint[];
  readonly emaSlow: LinePoint[];
  readonly rsi: LinePoint[];
}

/** Todas las series de las velas de 1h: velas, EMA rápida y lenta, y ADX. */
export interface Series1h {
  readonly candles: CandlestickData<UTCTimestamp>[];
  readonly emaFast: LinePoint[];
  readonly emaSlow: LinePoint[];
  readonly adx: LinePoint[];
}

/** Vela del contrato como vela del gráfico. */
export function toCandle(bar: Bar15m | Bar1h): CandlestickData<UTCTimestamp> {
  return { time: bar.t as UTCTimestamp, open: bar.o, high: bar.h, low: bar.l, close: bar.c };
}

/** Un indicador `null` es un punto vacío: la línea queda con un hueco en lugar de un valor inventado. */
export function toPoint(t: number, value: number | null): LinePoint {
  const time = t as UTCTimestamp;
  return value === null ? { time } : { time, value };
}

/** Una vela de 15m: la vela y un punto por línea. */
export function toSeries15m(bars: readonly Bar15m[]): Series15m {
  return {
    candles: bars.map(toCandle),
    emaFast: bars.map((b) => toPoint(b.t, b.indicators.emaFast)),
    emaSlow: bars.map((b) => toPoint(b.t, b.indicators.emaSlow)),
    rsi: bars.map((b) => toPoint(b.t, b.indicators.rsi)),
  };
}

/** Una vela de 1h: la vela y un punto por línea. */
export function toSeries1h(bars: readonly Bar1h[]): Series1h {
  return {
    candles: bars.map(toCandle),
    emaFast: bars.map((b) => toPoint(b.t, b.indicators.emaFast)),
    emaSlow: bars.map((b) => toPoint(b.t, b.indicators.emaSlow)),
    adx: bars.map((b) => toPoint(b.t, b.indicators.adx)),
  };
}

/** Hora de cada vela: lo que manda el servidor como `m` (minuto del día en Asunción), por tiempo de sesión `t`. */
export interface ClockIndex {
  /** Anota la hora de velas nuevas. */
  add(bars: readonly (Bar15m | Bar1h)[]): void;
  /** Descarta todo (al recargar la sesión). */
  clear(): void;
  /** `hh:mm` de `t`: el `m` del servidor si lo conocemos, y si no `t mod 86400` (se corre si hubo cambio de horario). */
  label(t: number): string;
}

export function createClockIndex(): ClockIndex {
  const minuteByT = new Map<number, number>();
  return {
    add(bars) {
      for (const b of bars) minuteByT.set(b.t, b.m);
    },
    clear() {
      minuteByT.clear();
    },
    label(t) {
      const m = minuteByT.get(t);
      return m === undefined ? clock(t) : clockFromMinute(m);
    },
  };
}
