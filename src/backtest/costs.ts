// Costos de ejecución del backtest (TB-16, parte 5): deslizamiento, comisiones y funding. Funciones puras.
import type { Costs } from './types.js';

/** Multiplica comisiones y deslizamiento (corrida de costos ×2); la misma señal con una ejecución más cara. */
export function scaleCosts(costs: Costs, multiplier: number): Costs {
  return {
    makerFeeRate: costs.makerFeeRate * multiplier,
    takerFeeRate: costs.takerFeeRate * multiplier,
    slippageRate: costs.slippageRate * multiplier,
  };
}

/** Precio de una orden a mercado con el deslizamiento en contra: la compra paga más, la venta cobra menos. */
export function marketFillPrice(action: 'buy' | 'sell', price: number, slippageRate: number): number {
  return action === 'buy' ? price * (1 + slippageRate) : price * (1 - slippageRate);
}

/** Comisión (positiva) de llenar `quantity` a `price` con la tasa `feeRate`. */
export function feeUsdt(price: number, quantity: number, feeRate: number): number {
  return price * Math.abs(quantity) * feeRate;
}

/** +1 para el largo, −1 para el corto. */
export function sideSign(side: 'long' | 'short'): 1 | -1 {
  return side === 'long' ? 1 : -1;
}

/**
 * Funding de un cobro: positivo si se cobra, negativo si se paga. `signedQuantity` es positiva en un largo y
 * negativa en un corto: con tasa positiva el largo paga y el corto cobra.
 */
export function fundingPaymentUsdt(signedQuantity: number, markPrice: number, fundingRate: number): number {
  const payment = signedQuantity * markPrice * fundingRate;
  return payment === 0 ? 0 : -payment;
}
