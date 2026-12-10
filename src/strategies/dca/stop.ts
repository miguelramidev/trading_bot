// Stop del Futures DCA: el más lejos de la entrada entre la EMA de 4h y el último swing de 4h (docs/strategy.md, sección 3).
import { ema } from '../../indicators/index.js';
import { at } from '../../indicators/guards.js';
import type { DcaConfig } from '../../config/dca.js';
import type { SymbolFilters } from '../../exchange/types.js';
import type { Side } from '../../risk/position-size.js';
import type { DcaBar } from './types.js';
import { snap } from '../round.js';

/** Stop elegido con sus dos candidatos. */
export interface StopLevels {
  /** Precio del stop, redondeado al `tickSize` hacia afuera (más lejos de la entrada). */
  stopPrice: number;
  ema4h: number;
  swingLevel: number;
  source: 'ema4h' | 'swing';
}

/**
 * Candidatos: EMA de `stopEmaPeriod` de 4h y mínimo (long) o máximo (short) de las últimas
 * `swingCandles` velas de 4h. Queda el que esté más lejos de la entrada: el menor en long, el mayor en short.
 * Devuelve `null` si la EMA todavía no tiene datos. No valida de qué lado de la entrada queda el stop.
 */
export function computeStop(
  side: Side,
  candles4h: readonly DcaBar[],
  config: DcaConfig,
  filters: SymbolFilters,
): StopLevels | null {
  if (candles4h.length === 0) return null;
  const ema4h = at(ema(candles4h.map((bar) => bar.close), config.stopEmaPeriod), candles4h.length - 1);
  if (Number.isNaN(ema4h)) return null;

  const swing = candles4h.slice(-config.swingCandles);
  const swingLevel = side === 'long' ? Math.min(...swing.map((b) => b.low)) : Math.max(...swing.map((b) => b.high));
  const useSwing = side === 'long' ? swingLevel <= ema4h : swingLevel >= ema4h;
  const raw = useSwing ? swingLevel : ema4h;
  const stopPrice = snap(raw, filters.tickSize, filters.tickDecimals, side === 'long' ? 'down' : 'up');
  return { stopPrice, ema4h, swingLevel, source: useSwing ? 'swing' : 'ema4h' };
}
