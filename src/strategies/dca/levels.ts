// Niveles que arma Binance para un Futures DCA: precios de las órdenes DCA, stop, take profit y cantidades.
// Los usan el plan (desde el cierre de la señal) y el simulador del backtest (desde el precio real de llenado de la base).
// Funciones puras: sin red, base, reloj ni logs.
import { at } from '../../indicators/guards.js';
import type { SymbolFilters } from '../../exchange/types.js';
import type { Side } from '../../risk/position-size.js';
import { clean, snap } from '../round.js';
import type { BinanceDcaFields, DcaOrder } from './types.js';

/** Precios del bloque "Configurar en Binance" desde un precio de referencia. */
export interface DcaLevels {
  /** Precio de las órdenes DCA 1..n, de la más cercana a la más lejana. */
  dcaPrices: number[];
  stopPrice: number;
}

/**
 * Precio del stop: referencia × (1 ∓ SL%), redondeado al tick hacia afuera (long más abajo, short más arriba).
 * `referencePrice` es el precio de la orden base.
 */
export function dcaStopPrice(side: Side, referencePrice: number, stopLossPct: number, filters: SymbolFilters): number {
  const sign = side === 'long' ? -1 : 1;
  return snap(referencePrice * (1 + sign * stopLossPct), filters.tickSize, filters.tickDecimals, side === 'long' ? 'down' : 'up');
}

/**
 * Precios de las órdenes DCA y del stop, como los coloca Binance respecto del precio de la base: la orden k a k
 * desviaciones (multiplicador de desviación 1) hacia el lado en contra, redondeada al tick en contra (long hacia
 * arriba, short hacia abajo: más pérdida si toca el stop); el stop hacia afuera.
 */
export function dcaLevels(
  side: Side,
  referencePrice: number,
  fields: Pick<BinanceDcaFields, 'priceDeviation' | 'stopLossPct' | 'maxDcaOrders'>,
  filters: SymbolFilters,
): DcaLevels {
  const sign = side === 'long' ? -1 : 1;
  const dcaPrices = Array.from({ length: fields.maxDcaOrders }, (_, i) =>
    snap(
      referencePrice * (1 + sign * (i + 1) * fields.priceDeviation),
      filters.tickSize,
      filters.tickDecimals,
      side === 'long' ? 'up' : 'down',
    ),
  );
  return { dcaPrices, stopPrice: dcaStopPrice(side, referencePrice, fields.stopLossPct, filters) };
}

/** Órdenes que arma Binance con esos márgenes: cantidad = margen × apalancamiento / precio, truncada al `stepSize`. */
export function armDcaOrders(
  margins: readonly number[],
  prices: readonly number[],
  leverage: number,
  filters: SymbolFilters,
): DcaOrder[] {
  return margins.map((margin, k) => {
    const price = at(prices, k);
    const quantity = snap((margin * leverage) / price, filters.stepSize, filters.stepDecimals, 'down');
    return { kind: k === 0 ? 'base' : 'dca', index: k, price, quantity, notional: clean(quantity * price), margin: clean(margin) };
  });
}

/** Precio del take profit: el precio promedio × (1 ± objetivo), al tick más cercano. */
export function dcaTakeProfitPrice(side: Side, averagePrice: number, takeProfitTarget: number, filters: SymbolFilters): number {
  const tp = takeProfitTarget * (side === 'long' ? 1 : -1);
  return snap(averagePrice * (1 + tp), filters.tickSize, filters.tickDecimals, 'nearest');
}
