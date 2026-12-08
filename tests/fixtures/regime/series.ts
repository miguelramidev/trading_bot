// Series sintéticas determinísticas de velas de 4h (openTime, alto, bajo, cierre) para probar el detector.
// No hay red ni azar: cada serie sale de una fórmula, así que siempre da las mismas velas.
import type { HlcBar } from '../../../src/indicators/index.js';
import type { RegimeBar } from '../../../src/regime/detector.js';

/** Separación entre velas de 4h, en ms (escrita a mano, no tomada de la configuración). */
export const FOUR_HOURS_MS = 14_400_000;

/** Apertura de la primera vela de las series: 2024-01-01T00:00:00Z. */
export const T0 = Date.UTC(2024, 0, 1);

/** Vela alrededor de un cierre, con una mecha fija de `wick` hacia cada lado. */
export function barAround(close: number, wick = 0.5): HlcBar {
  return { high: close + wick, low: close - wick, close };
}

/** Le pone `openTime = T0 + i * 4h` a cada vela, en el orden recibido. */
export function timed(bars: readonly HlcBar[]): RegimeBar[] {
  return bars.map((bar, i) => ({ ...bar, openTime: T0 + i * FOUR_HOURS_MS }));
}

function rangingRaw(count: number): HlcBar[] {
  return Array.from({ length: count }, (_, t) => {
    const amplitude = 6 * (1 - t / (count * 1.2)) + 0.5;
    return barAround(100 + amplitude * Math.sin(t * 0.9), 0.3);
  });
}

function uptrendRaw(count: number): HlcBar[] {
  return Array.from({ length: count }, (_, t) => barAround(100 + t * 0.8 + (t % 2 === 0 ? 0.3 : -0.3)));
}

function downtrendRaw(count: number): HlcBar[] {
  return Array.from({ length: count }, (_, t) => barAround(400 - t * 0.8 + (t % 2 === 0 ? 0.3 : -0.3)));
}

function shift(bar: HlcBar, delta: number): HlcBar {
  return { high: bar.high + delta, low: bar.low + delta, close: bar.close + delta };
}

/** Lateral: onda con amplitud que se achica, así el ancho de Bollinger baja respecto de su mediana. */
export function rangingBars(count = 400): RegimeBar[] {
  return timed(rangingRaw(count));
}

/** Tendencia alcista sostenida, con un pequeño zigzag. */
export function uptrendBars(count = 300): RegimeBar[] {
  return timed(uptrendRaw(count));
}

/** Tendencia bajista sostenida, con un pequeño zigzag. */
export function downtrendBars(count = 300): RegimeBar[] {
  return timed(downtrendRaw(count));
}

/** Sube fuerte `upCount` velas y después cae 108 de golpe en 18 velas: el ADX sigue alto pero el cierre queda bajo la EMA lenta. */
export function reversalBars(upCount = 250): RegimeBar[] {
  const up = Array.from({ length: upCount }, (_, t) => barAround(100 + t * 0.8));
  const last = (up[up.length - 1] as HlcBar).close;
  const down = Array.from({ length: 18 }, (_, t) => barAround(last - (t + 1) * 6));
  return timed([...up, ...down]);
}

/** Mercado que cambia de carácter varias veces (490 velas): lateral, alcista y bajista. */
export function mixedBars(): RegimeBar[] {
  return timed([...rangingRaw(250), ...uptrendRaw(120), ...downtrendRaw(120).map((b) => shift(b, -250))]);
}

/** Como `mixedBars` pero de 650 velas, con régimen distinto de dudoso después de la vela 500. */
export function longMixedBars(): RegimeBar[] {
  return timed([
    ...rangingRaw(250),
    ...uptrendRaw(150),
    ...downtrendRaw(150).map((b) => shift(b, -250)),
    ...rangingRaw(100),
  ]);
}
