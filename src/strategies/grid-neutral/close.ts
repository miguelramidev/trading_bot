// Cuándo recomendar cerrar un Futures Grid neutral abierto (docs/strategy.md sección 2, TB-8).
// Función pura: sin red, base, reloj ni logs.
import { defaultGridConfig, type GridConfig } from '../../config/grid.js';
import { adx, type HlcBar } from '../../indicators/index.js';
import type { GridPlan } from './plan.js';

/** Resultado: seguir con el grid o recomendar cerrarlo, con motivo en español. */
export type GridCloseDecision =
  | { close: false }
  | { close: true; code: 'out_of_range' | 'adx_trend'; reason: string };

/**
 * Decide si recomendar cerrar el grid. Recibe velas de 4h CERRADAS, de la más vieja a la más nueva;
 * se llama en cada cierre de vela. Cierra si la última vela cerró fuera del rango del plan (por debajo
 * del piso o por encima del techo) o si el ADX(`adxPeriod`) de la última vela supera `closeAdxMin`.
 * Con pocas velas para el ADX, solo se evalúa el rango.
 */
export function shouldCloseGrid(
  plan: Pick<GridPlan, 'lowerPrice' | 'upperPrice'>,
  candles: readonly HlcBar[],
  config: GridConfig = defaultGridConfig,
): GridCloseDecision {
  const last = candles.at(-1);
  if (last === undefined) return { close: false };

  if (last.close < plan.lowerPrice || last.close > plan.upperPrice) {
    return {
      close: true,
      code: 'out_of_range',
      reason: `Una vela de 4h cerró en ${last.close}, fuera del rango del grid (${plan.lowerPrice} a ${plan.upperPrice}).`,
    };
  }
  const adxValue = adx(candles, config.adxPeriod).at(-1);
  if (adxValue !== undefined && adxValue > config.closeAdxMin) {
    return {
      close: true,
      code: 'adx_trend',
      reason: `El ADX de 4h subió a ${adxValue.toFixed(1)} (más de ${config.closeAdxMin}): empezó una tendencia y el grid neutral pierde.`,
    };
  }
  return { close: false };
}
