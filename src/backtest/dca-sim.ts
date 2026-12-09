// Simulador de un Futures DCA orden por orden (TB-16, parte 5; docs/design/TB-16-backtest.md sección 4).
// Reglas pesimistas: la base entra a mercado con deslizamiento; una orden límite se llena solo si el precio la
// atraviesa; si en una vela caben el stop y el TP, gana el stop; si la vela abre del otro lado del stop, sale en la
// apertura; en la vela con un llenado el TP no se evalúa. Funciones puras: sin red, base, reloj ni logs.
import { at } from '../indicators/guards.js';
import type { SymbolFilters } from '../exchange/types.js';
import { armDcaOrders, dcaLevels, dcaTakeProfitPrice, type DcaPlan } from '../strategies/dca/index.js';
import { feeUsdt, fundingPaymentUsdt, marketFillPrice, sideSign } from './costs.js';
import type { ClosedPosition, Costs, DcaPosition, ExitReason, FundingCharge, PendingOrder, SimCandle, StepResult } from './types.js';

/** Liquidación estimada en margen aislado con el precio promedio (misma fórmula que `risk/` y el plan). */
function liquidationPrice(position: DcaPosition): number {
  const dir = sideSign(position.side);
  return (position.averagePrice * (1 - dir / position.leverage)) / (1 - dir * position.maintenanceMarginRate);
}

/**
 * Abre la posición: la base se llena a mercado en la apertura de `openCandle` con el deslizamiento en contra y
 * comisión taker. Con ese precio real se calculan las DCA, el stop y las cantidades (como las coloca Binance).
 * Las órdenes DCA no llenan en esta función: las evalúa `stepDca`, incluso con la misma vela.
 * @throws RangeError si la base queda en cantidad 0 al truncar al `stepSize`.
 */
export function openDca(
  plan: DcaPlan,
  openCandle: SimCandle,
  costs: Costs,
  filters: SymbolFilters,
  maintenanceMarginRate: number,
): DcaPosition {
  const { side, binance } = plan;
  const basePrice = marketFillPrice(side === 'long' ? 'buy' : 'sell', openCandle.open, costs.slippageRate);
  const { dcaPrices, stopPrice } = dcaLevels(side, basePrice, binance, filters);
  const orders = armDcaOrders(
    plan.orders.map((order) => order.margin),
    [basePrice, ...dcaPrices],
    binance.leverage,
    filters,
  );
  const base = at(orders, 0);
  if (base.quantity <= 0) throw new RangeError(`La base de ${plan.symbol} queda en cantidad 0 con el precio ${basePrice}.`);
  return {
    strategy: 'dca',
    symbol: plan.symbol,
    side,
    leverage: binance.leverage,
    maintenanceMarginRate,
    filters,
    openedAt: openCandle.openTime,
    stopPrice,
    takeProfitTarget: binance.takeProfitTarget,
    takeProfitPrice: dcaTakeProfitPrice(side, basePrice, binance.takeProfitTarget, filters),
    quantity: base.quantity,
    costBasis: base.quantity * basePrice,
    averagePrice: basePrice,
    pending: orders.slice(1).map(({ price, quantity }) => ({ price, quantity })),
    filledOrders: 1,
    totalOrders: orders.length,
    feesUsdt: feeUsdt(basePrice, base.quantity, costs.takerFeeRate),
    fundingUsdt: 0,
    riskUsdt: plan.maxLossUsdt,
  };
}

/** Llena `orders` (comisión maker, a su precio) y recalcula el promedio y el TP. */
function fillOrders(position: DcaPosition, orders: readonly PendingOrder[], costs: Costs): DcaPosition {
  if (orders.length === 0) return position;
  const quantity = orders.reduce((total, order) => total + order.quantity, position.quantity);
  const costBasis = orders.reduce((total, order) => total + order.price * order.quantity, position.costBasis);
  const fees = orders.reduce((total, order) => total + feeUsdt(order.price, order.quantity, costs.makerFeeRate), 0);
  const averagePrice = costBasis / quantity;
  return {
    ...position,
    quantity,
    costBasis,
    averagePrice,
    takeProfitPrice: dcaTakeProfitPrice(position.side, averagePrice, position.takeProfitTarget, position.filters),
    pending: position.pending.filter((order) => !orders.includes(order)),
    filledOrders: position.filledOrders + orders.length,
    feesUsdt: position.feesUsdt + fees,
  };
}

/**
 * Cierra toda la posición a `exitPrice` con comisión taker. Si el precio de salida llega a la liquidación (salvo en
 * el TP), la pérdida bruta es el margen puesto (las comisiones y el funding se suman aparte) y el motivo pasa a `liquidation`.
 */
function closePosition(
  position: DcaPosition,
  exitPrice: number,
  reason: ExitReason,
  costs: Costs,
  closedAt: number,
): ClosedPosition {
  const dir = sideSign(position.side);
  const feesUsdt = position.feesUsdt + feeUsdt(exitPrice, position.quantity, costs.takerFeeRate);
  const rawGross = dir * (exitPrice * position.quantity - position.costBasis);
  const liquidated = reason !== 'take_profit' && dir * (exitPrice - liquidationPrice(position)) <= 0;
  const grossPnlUsdt = liquidated ? -(position.costBasis / position.leverage) : rawGross;
  const netPnlUsdt = grossPnlUsdt - feesUsdt + position.fundingUsdt;
  return {
    strategy: 'dca',
    symbol: position.symbol,
    side: position.side,
    openedAt: position.openedAt,
    closedAt,
    exitReason: liquidated ? 'liquidation' : reason,
    exitPrice,
    riskUsdt: position.riskUsdt,
    grossPnlUsdt,
    feesUsdt,
    fundingUsdt: position.fundingUsdt,
    netPnlUsdt,
    filledOrders: position.filledOrders,
    totalOrders: position.totalOrders,
    cycles: 0,
  };
}

/** Salida a mercado: en un largo se vende (el precio baja por el deslizamiento) y en un corto se compra. */
function marketExit(position: DcaPosition, price: number, costs: Costs): number {
  return marketFillPrice(position.side === 'long' ? 'sell' : 'buy', price, costs.slippageRate);
}

/**
 * Simula una vela de 1h. En orden: salto del stop en la apertura (sale en la apertura, tras llenar todas las DCA
 * pendientes del lado del stop); stop tocado (llena las pendientes y sale en el stop con deslizamiento; gana sobre
 * el TP); llenado de las DCA que el precio atravesó (`low < precio` en un largo) y TP recalculado; y TP (con
 * `high > TP`) solo si en esta vela no se llenó nada, base incluida.
 */
export function stepDca(position: DcaPosition, candle: SimCandle, costs: Costs): StepResult<DcaPosition> {
  const dir = sideSign(position.side);
  const against = dir === 1 ? candle.low : candle.high;
  const favorable = dir === 1 ? candle.high : candle.low;
  const closedAt = candle.closeTime + 1;

  const gapped = dir * (candle.open - position.stopPrice) <= 0;
  if (gapped || dir * (against - position.stopPrice) <= 0) {
    const beforeStop = position.pending.filter((order) => dir * (order.price - position.stopPrice) > 0);
    const filled = fillOrders(position, beforeStop, costs);
    const exitPrice = marketExit(filled, gapped ? candle.open : position.stopPrice, costs);
    return { closed: closePosition(filled, exitPrice, 'stop', costs, closedAt) };
  }

  const reached = position.pending.filter((order) => dir * (against - order.price) < 0);
  const updated = fillOrders(position, reached, costs);
  const filledThisCandle = reached.length > 0 || position.openedAt === candle.openTime;
  if (!filledThisCandle && dir * (favorable - position.takeProfitPrice) > 0) {
    return { closed: closePosition(updated, position.takeProfitPrice, 'take_profit', costs, closedAt) };
  }
  return { position: updated };
}

/** Cobra o paga una fila de funding con la posición que hay ahora (largo paga con tasa positiva). */
export function applyDcaFunding(position: DcaPosition, charge: FundingCharge): DcaPosition {
  const signedQuantity = sideSign(position.side) * position.quantity;
  return { ...position, fundingUsdt: position.fundingUsdt + fundingPaymentUsdt(signedQuantity, charge.markPrice, charge.rate) };
}

/** Cierre a mercado en la apertura de la vela (`close_signal` y otros programados): `closedAt = candle.openTime`. */
export function closeDcaAtOpen(position: DcaPosition, candle: SimCandle, reason: ExitReason, costs: Costs): ClosedPosition {
  return closePosition(position, marketExit(position, candle.open, costs), reason, costs, candle.openTime);
}

/** Cierre a mercado al cierre de la vela (`end_of_data`): `closedAt = candle.closeTime + 1`. */
export function closeDcaAtClose(position: DcaPosition, candle: SimCandle, reason: ExitReason, costs: Costs): ClosedPosition {
  return closePosition(position, marketExit(position, candle.close, costs), reason, costs, candle.closeTime + 1);
}

/**
 * Resultado neto no realizado a `price`: ganancia o pérdida de lo llenado, menos las comisiones ya pagadas, más el
 * funding acumulado. No descuenta la comisión de cierre.
 */
export function markDcaToMarket(position: DcaPosition, price: number): number {
  const dir = sideSign(position.side);
  return dir * (price * position.quantity - position.costBasis) - position.feesUsdt + position.fundingUsdt;
}
