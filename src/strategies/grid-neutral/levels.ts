// Regla de niveles del Grid neutral: redondeos al filtro del par, rango, cantidad de grillas, niveles y rentabilidad por grilla.
// La comparten el plan del Grid de 4h (`plan.ts`) y el grid de 1h del backtest. Funciones puras, extraídas de `plan.ts` sin cambiar su lógica.
import type { GridConfig } from '../../config/grid.js';
import type { SymbolFilters } from '../../exchange/types.js';
import type { HlcBar } from '../../indicators/index.js';

/** Tolerancia para no perder un paso o una grilla por error de coma flotante. */
export const EPSILON = 1e-9;

/** Redondea `value` a `decimals` decimales. */
export function roundTo(value: number, decimals: number): number {
  return Number(value.toFixed(decimals));
}

/** Redondea a un múltiplo del paso, hacia arriba o hacia abajo, con enteros para evitar errores de coma flotante. */
export function snapToStep(value: number, step: number, decimals: number, direction: 'up' | 'down'): number {
  const units = Math.round(step * 10 ** decimals);
  const ratio = (value * 10 ** decimals) / units;
  const count = direction === 'up' ? Math.ceil(ratio - EPSILON) : Math.floor(ratio + EPSILON);
  return roundTo((count * units) / 10 ** decimals, decimals);
}

/** Redondea al múltiplo más cercano del paso. */
export function snapToNearestTick(value: number, tickSize: number, decimals: number): number {
  const units = Math.round(tickSize * 10 ** decimals);
  return roundTo((Math.round((value * 10 ** decimals) / units) * units) / 10 ** decimals, decimals);
}

/** Piso y techo del rango: mínimo de los `low` hacia abajo y máximo de los `high` hacia arriba, al `tickSize`. */
export function rangeBounds(recent: readonly HlcBar[], filters: SymbolFilters): { lower: number; upper: number } {
  return {
    lower: snapToStep(Math.min(...recent.map((c) => c.low)), filters.tickSize, filters.tickDecimals, 'down'),
    upper: snapToStep(Math.max(...recent.map((c) => c.high)), filters.tickSize, filters.tickDecimals, 'up'),
  };
}

/** Cantidad máxima de grillas que cumple la separación mínima contra el techo (paso ÷ techo ≥ minGridSpacing), sin pasar de `maxGrids`. */
export function maxGridsBySpacing(lower: number, upper: number, config: Pick<GridConfig, 'minGridSpacing' | 'maxGrids'>): number {
  const bySpacing = Math.floor((upper - lower) / (upper * config.minGridSpacing) + EPSILON);
  return Math.min(bySpacing, config.maxGrids);
}

/** Los N+1 niveles de la grilla (piso, ..., techo) con cada nivel redondeado al `tickSize`, como hace Binance. */
export function roundedLevels(lower: number, step: number, grids: number, filters: SymbolFilters): number[] {
  return Array.from({ length: grids + 1 }, (_, k) =>
    snapToNearestTick(lower + k * step, filters.tickSize, filters.tickDecimals),
  );
}

/** Menor intervalo entre niveles vecinos. */
export function minInterval(levels: readonly number[]): number {
  return Math.min(...levels.slice(1).map((level, k) => level - (levels[k] ?? level)));
}

/**
 * Ganancia por grilla neta de comisión: `max` contra el piso (mejor caso) y `min` contra el techo (peor caso),
 * con el paso entre grillas `step`.
 */
export function profitPerGridRates(
  step: number,
  lower: number,
  upper: number,
  makerFeeRate: number,
): { min: number; max: number } {
  return {
    max: (1 - makerFeeRate) * (step / lower) - 2 * makerFeeRate,
    min: (1 - makerFeeRate) * (step / (upper - step)) - 2 * makerFeeRate,
  };
}
