// Validación de las velas que recibe el asesor de Futures DCA (regla 5: sin mirar el futuro). Función pura.
import { INTERVAL_MS } from '../../exchange/types.js';
import { at } from '../../indicators/guards.js';
import type { DcaBar } from './types.js';

/** Primer problema de una serie: valores no finitos, vela incoherente, orden o separación distinta del intervalo. */
function seriesProblem(name: string, bars: readonly DcaBar[], intervalMs: number): string | null {
  for (let i = 0; i < bars.length; i++) {
    const bar = at(bars, i);
    if (![bar.openTime, bar.open, bar.high, bar.low, bar.close].every(Number.isFinite)) {
      return `Velas de ${name}: la vela ${i} tiene valores no finitos.`;
    }
    if (![bar.open, bar.high, bar.low, bar.close].every((price) => price > 0)) {
      return `Velas de ${name}: la vela ${i} tiene precios menores o iguales a cero.`;
    }
    const coherent = bar.low <= bar.open && bar.low <= bar.close && bar.high >= bar.open && bar.high >= bar.close;
    if (!coherent) return `Velas de ${name}: la vela ${i} rompe low <= open, close <= high.`;
    if (i > 0 && bar.openTime - at(bars, i - 1).openTime !== intervalMs) {
      return `Velas de ${name}: la vela ${i} no está separada exactamente ${intervalMs} ms de la anterior.`;
    }
  }
  return null;
}

/**
 * Comprueba las dos series (no vacías): cada una finita, coherente, ordenada y con el intervalo exacto,
 * alineada a su intervalo, y que la última vela de 4h sea la última 4h cerrada: ni después del final de la
 * última de 1h (miraría el futuro) ni terminada 4h o más antes (stop con datos viejos).
 * @returns el motivo en español del primer problema, o `null` si está todo bien.
 */
export function candlesProblem(candles1h: readonly DcaBar[], candles4h: readonly DcaBar[]): string | null {
  const problem = seriesProblem('1h', candles1h, INTERVAL_MS['1h']) ?? seriesProblem('4h', candles4h, INTERVAL_MS['4h']);
  if (problem) return problem;
  const misaligned = [candles1h, candles4h].some((bars, s) => at(bars, 0).openTime % (s === 0 ? INTERVAL_MS['1h'] : INTERVAL_MS['4h']) !== 0);
  if (misaligned) return 'Las velas no están alineadas a su intervalo (1h a la hora, 4h a 00/04/08/12/16/20 UTC).';
  const end1h = at(candles1h, candles1h.length - 1).openTime + INTERVAL_MS['1h'];
  const end4h = at(candles4h, candles4h.length - 1).openTime + INTERVAL_MS['4h'];
  if (end4h > end1h) return 'La última vela de 4h termina después de la última de 1h: usaría datos del futuro.';
  if (end4h <= end1h - INTERVAL_MS['4h']) return 'La última vela de 4h es vieja: tiene que ser la última 4h cerrada disponible.';
  return null;
}
