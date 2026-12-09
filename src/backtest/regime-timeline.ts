// Línea de régimen del backtest (TB-16): una lectura de `detectRegime` por cada vela de 4h, calculada una sola vez sobre toda la serie.
// Función pura: velas y configuración entran, lecturas salen. `detectRegime` es causal (la lectura de la vela t solo usa datos hasta t),
// así que la línea no mira el futuro; la única diferencia con el bot en vivo es la semilla de la EMA200 (ver docs/design/TB-16-backtest.md, sección 3).
import { defaultRegimeConfig, type RegimeConfig } from '../config/regime.js';
import type { Candle } from '../exchange/types.js';
import { detectRegime, type RegimeReading } from '../regime/detector.js';

/**
 * Para cada vela, el índice de la primera vela de su tramo contiguo (sin huecos de `intervalMs`).
 * Una ventana que termina en `i` y empieza en `j` cruza un hueco si `starts[i] > j`.
 */
export function segmentStarts(candles: readonly Pick<Candle, 'openTime'>[], intervalMs: number): number[] {
  const starts: number[] = [];
  let start = 0;
  candles.forEach((candle, i) => {
    const previous = candles[i - 1];
    if (previous !== undefined && candle.openTime - previous.openTime !== intervalMs) start = i;
    starts.push(start);
  });
  return starts;
}

/**
 * Una lectura de régimen por vela de 4h, alineada con `candles4h`. La serie se parte en tramos contiguos y cada uno se calcula por
 * separado: después de un hueco el calentamiento empieza de nuevo (régimen dudoso), como le pasaría al bot.
 * @throws RangeError si una vela es incoherente (lo valida `detectRegime`).
 */
export function buildRegimeTimeline(candles4h: readonly Candle[], config: RegimeConfig = defaultRegimeConfig): RegimeReading[] {
  const starts = segmentStarts(candles4h, config.candleIntervalMs);
  const readings: RegimeReading[] = [];
  let from = 0;
  for (let i = 1; i <= candles4h.length; i += 1) {
    if (i < candles4h.length && starts[i] === starts[from]) continue;
    readings.push(...detectRegime(candles4h.slice(from, i), config));
    from = i;
  }
  return readings;
}
