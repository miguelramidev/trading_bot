// Simulador de una operación directa, sin bot de Binance (TB-31; reglas de llenado en docs/backtest.md sección 4).
// Reglas pesimistas, las de TB-16: la entrada a mercado se llena en la apertura con deslizamiento en contra; una
// orden límite solo se llena si el precio la atraviesa; el stop sale a mercado (taker + deslizamiento); el TP es una
// orden límite (maker) que solo se llena si el precio la atraviesa; si en una vela caben el stop y el TP, gana el
// stop; si la vela abre más allá del stop se sale en la apertura; en la vela del llenado el TP no se evalúa; si el
// precio llega a la liquidación, la pérdida bruta se corta en el margen (como el DCA).
// Funciones puras: sin red, base, reloj ni logs. Una decisión en la vela t solo usa datos hasta t.
import type { RiskConfig } from '../config/risk.js';
import type { SymbolFilters } from '../exchange/types.js';
import { calculatePositionSize, type Side } from '../risk/position-size.js';
import { feeUsdt, fundingPaymentUsdt, marketFillPrice, sideSign } from './costs.js';
import type {
  Costs,
  DirectClosedPosition,
  DirectPendingOrder,
  DirectPosition,
  DirectRejectionCode,
  DirectSignal,
  ExitReason,
  FundingCharge,
  SimCandle,
} from './types.js';

/** Resultado de `openDirect`: rechazada por `risk/`, abierta a mercado o con la límite puesta (sin llenar todavía). */
export type DirectOpenResult =
  | { status: 'rejected'; code: DirectRejectionCode; reason: string }
  | { status: 'open'; position: DirectPosition }
  | { status: 'pending'; order: DirectPendingOrder };

/** Resultado de `stepDirectPending`: la límite sigue sin llenar o se llenó en esta vela. */
export type DirectPendingResult = { status: 'pending'; order: DirectPendingOrder } | { status: 'open'; position: DirectPosition };

/** El take profit tiene que estar del lado de la ganancia respecto de la entrada. */
function takeProfitIsValid(side: Side, entryPrice: number, takeProfitPrice: number): boolean {
  return sideSign(side) * (takeProfitPrice - entryPrice) > 0;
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

function buildPosition(order: DirectPendingOrder, fill: EntryFill, candle: SimCandle): DirectPosition {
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
    quantity: order.quantity,
    feesUsdt: feeUsdt(fill.price, order.quantity, fill.feeRate),
    fundingUsdt: 0,
    riskUsdt: order.riskUsdt,
    marginUsdt: order.marginUsdt,
    liquidationPrice: order.liquidationPrice,
  };
}

/**
 * Pide la operación en `candle` (la vela siguiente a la decisión). La cantidad sale de `calculatePositionSize`
 * con el precio de entrada real: la apertura con deslizamiento (mercado o límite ejecutable en el acto) o el precio
 * de la límite. Si `risk/` rechaza o el TP está mal puesto, no se abre nada. Una límite se evalúa en esta misma
 * vela: si se llena devuelve `open`, si no `pending`. La vela de apertura la evalúa después `stepDirect`
 * (el stop cuenta, el TP no), igual que en el DCA.
 */
export function openDirect(
  signal: DirectSignal,
  capital: number,
  candle: SimCandle,
  costs: Costs,
  filters: SymbolFilters,
  riskConfig: RiskConfig,
): DirectOpenResult {
  const { side, stopPrice, takeProfitPrice, entry } = signal;
  const fill: EntryFill | null =
    entry.type === 'market'
      ? { price: marketFillPrice(entryAction(side), candle.open, costs.slippageRate), feeRate: costs.takerFeeRate }
      : limitEntryFill(side, entry.price, candle, costs);
  const entryPrice = fill?.price ?? (entry.type === 'limit' ? entry.price : candle.open);
  const size = calculatePositionSize({ capital, entry: entryPrice, stop: stopPrice, side, filters, config: riskConfig });
  if (!size.ok) return { status: 'rejected', code: size.code, reason: size.reason };
  if (!takeProfitIsValid(side, entryPrice, takeProfitPrice)) {
    return { status: 'rejected', code: 'invalid_take_profit', reason: 'El take profit tiene que estar del lado de la ganancia respecto de la entrada.' };
  }
  const order: DirectPendingOrder = {
    signal: { ...signal, entry: entry.type === 'limit' ? entry : { type: 'limit', price: entryPrice } },
    filters,
    quantity: size.quantity,
    riskUsdt: size.riskUsdt,
    marginUsdt: size.margin,
    liquidationPrice: size.liquidationPrice,
    placedAt: candle.openTime,
  };
  if (fill) return { status: 'open', position: buildPosition(order, fill, candle) };
  return { status: 'pending', order };
}

/**
 * Evalúa una orden límite pendiente contra una vela posterior a la que se puso (reglas en `limitEntryFill`). Si no
 * se llena sigue pendiente; quien llama decide hasta cuándo esperarla. Tras el llenado, la misma vela la evalúa `stepDirect`.
 */
export function stepDirectPending(order: DirectPendingOrder, candle: SimCandle, costs: Costs): DirectPendingResult {
  const fill = limitEntryFill(order.signal.side, order.signal.entry.price, candle, costs);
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
 * siempre a mercado con deslizamiento y gana sobre el TP) y TP (con `high > TP` en un largo, `low < TP` en un corto,
 * comisión maker) solo si la posición no se abrió en esta vela.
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
