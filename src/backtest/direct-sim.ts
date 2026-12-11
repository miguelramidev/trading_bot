// Simulador de una operación directa, sin bot de Binance (TB-31, TB-34; reglas de llenado en docs/backtest.md sección 4).
// Reglas pesimistas, las de TB-16: una orden límite solo se llena si el precio la atraviesa (o la vela abre ya más allá:
// se llena en la apertura con deslizamiento); la orden vence en la vela `validUntil` y se cancela si una vela abre en el
// stop o más allá antes del llenado; el stop sale a mercado (taker + deslizamiento); el TP es una
// orden límite (maker) que solo se llena si el precio la atraviesa (con `takeProfitOrder: 'market'` es taker y sale al tocarlo,
// al precio del objetivo con deslizamiento, también si la vela abre más allá); la entrada puede ser a mercado (apertura de
// la vela con deslizamiento y comisión taker); si en una vela caben el stop y el TP, gana el
// stop; si la vela abre más allá del stop se sale en la apertura; en la vela del llenado el TP no se evalúa; si el
// precio llega a la liquidación, la pérdida bruta se corta en el margen (como el DCA).
// Funciones puras: sin red, base, reloj ni logs. Una decisión en la vela t solo usa datos hasta t.
import type { Side } from '../risk/position-size.js';
import { feeUsdt, fundingPaymentUsdt, marketFillPrice, sideSign } from './costs.js';
import type {
  Costs,
  DirectClosedPosition,
  DirectOrder,
  DirectPendingOrder,
  DirectPosition,
  ExitReason,
  FundingCharge,
  SimCandle,
} from './types.js';

/** Por qué se cancela una orden sin abrir nada: la vela abre en el stop o más allá, con la orden todavía sin llenar. */
export type DirectCancelCode = 'gap_through_stop';

/** Resultado de `openDirect`: cancelada, abierta en la misma vela de la orden o con la límite puesta (sin llenar todavía). */
export type DirectOpenResult =
  | { status: 'cancelled'; code: DirectCancelCode }
  | { status: 'open'; position: DirectPosition }
  | { status: 'pending'; order: DirectPendingOrder };

/** Resultado de `stepDirectPending`: sigue sin llenar, se llenó en esta vela, se canceló o venció. */
export type DirectPendingResult =
  | { status: 'pending'; order: DirectPendingOrder }
  | { status: 'open'; position: DirectPosition }
  | { status: 'cancelled'; code: DirectCancelCode }
  | { status: 'expired' };

/** La vela abre en el stop o más allá (del lado de la pérdida): no se puede entrar. */
function opensThroughStop(side: Side, stopPrice: number, candle: SimCandle): boolean {
  return sideSign(side) * (candle.open - stopPrice) <= 0;
}

/** Lado de la orden que abre: el largo compra y el corto vende. */
function entryAction(side: Side): 'buy' | 'sell' {
  return side === 'long' ? 'buy' : 'sell';
}

/** Cómo se llena una entrada: precio y tasa de comisión. */
interface EntryFill {
  price: number;
  feeRate: number;
}

/**
 * Llenado de una orden límite en una vela, o `null` si no se llena. Si la vela abre ya más allá de la límite
 * (compra límite por encima de la apertura, venta por debajo, o gap a través), se ejecuta en el acto: a la apertura
 * con deslizamiento y comisión taker, sin pasar de la límite. Si no, se llena solo si el precio la atraviesa
 * (`low < precio` en un largo, `high > precio` en un corto), a su precio y con comisión maker.
 */
function limitEntryFill(side: Side, limitPrice: number, candle: SimCandle, costs: Costs): EntryFill | null {
  const dir = sideSign(side);
  if (dir * (limitPrice - candle.open) > 0) {
    const slipped = marketFillPrice(entryAction(side), candle.open, costs.slippageRate);
    return { price: dir === 1 ? Math.min(limitPrice, slipped) : Math.max(limitPrice, slipped), feeRate: costs.takerFeeRate };
  }
  const reached = side === 'long' ? candle.low < limitPrice : candle.high > limitPrice;
  return reached ? { price: limitPrice, feeRate: costs.makerFeeRate } : null;
}

function buildPosition(order: DirectOrder, fill: EntryFill, candle: SimCandle): DirectPosition {
  const { signal } = order;
  return {
    strategy: 'direct',
    symbol: signal.symbol,
    side: signal.side,
    filters: order.filters,
    openedAt: candle.openTime,
    entryPrice: fill.price,
    stopPrice: signal.stopPrice,
    takeProfitPrice: signal.takeProfitPrice,
    takeProfitOrder: signal.takeProfitOrder,
    quantity: order.quantity,
    feesUsdt: feeUsdt(fill.price, order.quantity, fill.feeRate),
    fundingUsdt: 0,
    riskUsdt: order.riskUsdt,
    marginUsdt: order.marginUsdt,
    liquidationPrice: order.liquidationPrice,
  };
}

/**
 * Pone la orden ya dimensionada en `candle` (la vela siguiente a la decisión). Si la vela abre en el stop o más allá, la orden
 * se cancela sin abrir nada (`gap_through_stop`). Si la entrada es a mercado, se llena a la apertura con deslizamiento y comisión
 * taker (nunca queda `pending`; `validUntil` no se usa). Si no, la límite se evalúa en esta misma vela: si se llena devuelve `open`,
 * si no `pending`. La vela de apertura la evalúa después `stepDirect` (el stop cuenta, el TP no), igual que en el DCA.
 */
export function openDirect(order: DirectOrder, candle: SimCandle, costs: Costs): DirectOpenResult {
  const { signal } = order;
  if (opensThroughStop(signal.side, signal.stopPrice, candle)) return { status: 'cancelled', code: 'gap_through_stop' };
  if (signal.entry.type === 'market') {
    const price = marketFillPrice(entryAction(signal.side), candle.open, costs.slippageRate);
    return { status: 'open', position: buildPosition(order, { price, feeRate: costs.takerFeeRate }, candle) };
  }
  const placed: DirectPendingOrder = { ...order, placedAt: candle.openTime };
  const fill = limitEntryFill(signal.side, signal.entry.price, candle, costs);
  if (fill) return { status: 'open', position: buildPosition(placed, fill, candle) };
  return { status: 'pending', order: placed };
}

/**
 * Evalúa una orden límite pendiente contra una vela posterior a la que se puso. En orden: si la vela abre en `validUntil` o
 * después, vence (antes de mirar el precio); si abre en el stop o más allá, se cancela; si el precio atraviesa la límite
 * (reglas en `limitEntryFill`), se llena; si no, sigue pendiente. Tras el llenado, la misma vela la evalúa `stepDirect`.
 */
export function stepDirectPending(order: DirectPendingOrder, candle: SimCandle, costs: Costs): DirectPendingResult {
  if (candle.openTime >= order.validUntil) return { status: 'expired' };
  const { signal } = order;
  if (opensThroughStop(signal.side, signal.stopPrice, candle)) return { status: 'cancelled', code: 'gap_through_stop' };
  if (signal.entry.type === 'market') throw new Error('una entrada a mercado no queda pendiente');
  const fill = limitEntryFill(signal.side, signal.entry.price, candle, costs);
  if (!fill) return { status: 'pending', order };
  return { status: 'open', position: buildPosition(order, fill, candle) };
}

/**
 * Cierra toda la posición a `exitPrice` y cobra la comisión de salida con `exitFeeRate`. Si la salida llega a la
 * liquidación (salvo en el TP), la pérdida bruta es el margen puesto y el motivo pasa a `liquidation`; las
 * comisiones y el funding se suman aparte (como el DCA).
 */
function closePosition(
  position: DirectPosition,
  exitPrice: number,
  exitFeeRate: number,
  reason: ExitReason,
  closedAt: number,
): DirectClosedPosition {
  const dir = sideSign(position.side);
  const liquidated = reason !== 'take_profit' && dir * (exitPrice - position.liquidationPrice) <= 0;
  const grossPnlUsdt = liquidated ? -position.marginUsdt : dir * (exitPrice - position.entryPrice) * position.quantity;
  const feesUsdt = position.feesUsdt + feeUsdt(exitPrice, position.quantity, exitFeeRate);
  const netPnlUsdt = grossPnlUsdt - feesUsdt + position.fundingUsdt;
  return {
    strategy: 'direct',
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
    filledOrders: 1,
    totalOrders: 1,
    cycles: 0,
    rMultiple: netPnlUsdt / position.riskUsdt,
  };
}

/** Salida a mercado: en un largo se vende (el precio baja por el deslizamiento) y en un corto se compra. */
function marketExit(position: DirectPosition, price: number, costs: Costs): number {
  return marketFillPrice(position.side === 'long' ? 'sell' : 'buy', price, costs.slippageRate);
}

/**
 * Simula una vela de 1h. En orden: stop (si la vela abre más allá del stop, sale en la apertura; si no, en el stop;
 * siempre a mercado con deslizamiento y gana sobre el TP) y TP solo si la posición no se abrió en esta vela. TP límite: se
 * llena si el precio lo atraviesa (`high > TP` en un largo, `low < TP` en un corto), al precio del TP y con comisión maker.
 * TP a mercado: dispara al tocarlo (`high >= TP`, `low <= TP`) y sale al precio del TP con deslizamiento y comisión taker,
 * también si la vela abre más allá (sin la mejora de la apertura).
 */
export function stepDirect(
  position: DirectPosition,
  candle: SimCandle,
  costs: Costs,
): { position: DirectPosition } | { closed: DirectClosedPosition } {
  const dir = sideSign(position.side);
  const against = dir === 1 ? candle.low : candle.high;
  const favorable = dir === 1 ? candle.high : candle.low;
  const closedAt = candle.closeTime + 1;

  const gapped = dir * (candle.open - position.stopPrice) <= 0;
  if (gapped || dir * (against - position.stopPrice) <= 0) {
    const exitPrice = marketExit(position, gapped ? candle.open : position.stopPrice, costs);
    return { closed: closePosition(position, exitPrice, costs.takerFeeRate, 'stop', closedAt) };
  }
  const openedThisCandle = position.openedAt === candle.openTime;
  if (!openedThisCandle && position.takeProfitOrder === 'market' && dir * (favorable - position.takeProfitPrice) >= 0) {
    const exitPrice = marketExit(position, position.takeProfitPrice, costs);
    return { closed: closePosition(position, exitPrice, costs.takerFeeRate, 'take_profit', closedAt) };
  }
  if (!openedThisCandle && dir * (favorable - position.takeProfitPrice) > 0) {
    return { closed: closePosition(position, position.takeProfitPrice, costs.makerFeeRate, 'take_profit', closedAt) };
  }
  return { position };
}

/** Cobra o paga una fila de funding con la posición abierta (largo paga con tasa positiva). */
export function applyDirectFunding(position: DirectPosition, charge: FundingCharge): DirectPosition {
  const signedQuantity = sideSign(position.side) * position.quantity;
  return { ...position, fundingUsdt: position.fundingUsdt + fundingPaymentUsdt(signedQuantity, charge.markPrice, charge.rate) };
}

/** Cierre a mercado en la apertura de la vela (cierres programados): `closedAt = candle.openTime`. */
export function closeDirectAtOpen(position: DirectPosition, candle: SimCandle, reason: ExitReason, costs: Costs): DirectClosedPosition {
  return closePosition(position, marketExit(position, candle.open, costs), costs.takerFeeRate, reason, candle.openTime);
}

/** Cierre a mercado al cierre de la vela (`end_of_data`): `closedAt = candle.closeTime + 1`. */
export function closeDirectAtClose(position: DirectPosition, candle: SimCandle, reason: ExitReason, costs: Costs): DirectClosedPosition {
  return closePosition(position, marketExit(position, candle.close, costs), costs.takerFeeRate, reason, candle.closeTime + 1);
}

/** Resultado neto no realizado a `price`: ganancia o pérdida, menos comisiones ya pagadas, más funding. No descuenta la comisión de cierre. */
export function markDirectToMarket(position: DirectPosition, price: number): number {
  return sideSign(position.side) * (price - position.entryPrice) * position.quantity - position.feesUsdt + position.fundingUsdt;
}
