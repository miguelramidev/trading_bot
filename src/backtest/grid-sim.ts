// Simulador de un Futures Grid neutral nivel por nivel (TB-16, parte 5; docs/design/TB-16-backtest.md sección 4).
// Reglas pesimistas: una orden límite se llena solo si el precio la atraviesa (tocar no alcanza); un stop se activa
// con solo tocarlo; cada vela se recorre de las dos formas posibles (O→H→L→C y O→L→H→C) y se queda la peor.
// Funciones puras: sin red, base, reloj ni logs.
import type { GridPlan } from '../strategies/grid-neutral/plan.js';
import { feeUsdt, fundingPaymentUsdt, marketFillPrice } from './costs.js';
import type { ClosedPosition, Costs, ExitReason, FundingCharge, GridPosition, SimCandle, StepResult } from './types.js';

/** Posición de trabajo: el recorrido de una vela la modifica en una copia, nunca la que recibió. */
type Draft = { -readonly [K in keyof GridPosition]: GridPosition[K] };

/** Cantidad firmada: positiva si está larga, negativa si está corta. */
function signedQuantity(grid: GridPosition): number {
  return grid.quantityPerGrid * (grid.initialEmpty - grid.empty);
}

/** Índice del nivel más cercano a `price` (el de abajo si empata): el que Binance deja vacío al arrancar. */
function nearestLevelIndex(levels: readonly number[], price: number): number {
  let best = 0;
  levels.forEach((level, index) => {
    if (Math.abs(level - price) < Math.abs((levels[best] ?? level) - price)) best = index;
  });
  return best;
}

/**
 * Abre la posición con la apertura de `openCandle` como precio inicial: el nivel más cercano queda vacío, hay
 * compras en los niveles de abajo y ventas en los de arriba, y la posición arranca en 0. No llena nada: `stepGrid`
 * evalúa la misma vela.
 */
export function openGrid(plan: GridPlan, openCandle: SimCandle): GridPosition {
  const initialEmpty = nearestLevelIndex(plan.levels, openCandle.open);
  return {
    strategy: 'grid',
    symbol: plan.symbol,
    side: 'neutral',
    openedAt: openCandle.openTime,
    levels: plan.levels,
    quantityPerGrid: plan.quantityPerGrid,
    stopBottomPrice: plan.stopBottomPrice,
    stopTopPrice: plan.stopTopPrice,
    initialEmpty,
    empty: initialEmpty,
    cash: 0,
    feesUsdt: 0,
    fundingUsdt: 0,
    fills: 0,
    cycles: 0,
    riskUsdt: plan.maxLossUsdt,
  };
}

/** Nivel `index`; los índices los acota quien llama. */
function levelAt(grid: Draft, index: number): number {
  const level = grid.levels[index];
  if (level === undefined) throw new RangeError(`Nivel ${index} fuera de la grilla de ${grid.levels.length} niveles.`);
  return level;
}

/** Llena la compra del nivel `empty − 1` (maker, a su precio): el nivel vacío baja uno. */
function fillBuy(grid: Draft, costs: Costs): void {
  const price = levelAt(grid, grid.empty - 1);
  if (grid.empty > grid.initialEmpty) grid.cycles += 1;
  grid.cash -= grid.quantityPerGrid * price;
  grid.feesUsdt += feeUsdt(price, grid.quantityPerGrid, costs.makerFeeRate);
  grid.empty -= 1;
  grid.fills += 1;
}

/** Llena la venta del nivel `empty + 1` (maker, a su precio): el nivel vacío sube uno. */
function fillSell(grid: Draft, costs: Costs): void {
  const price = levelAt(grid, grid.empty + 1);
  if (grid.empty < grid.initialEmpty) grid.cycles += 1;
  grid.cash += grid.quantityPerGrid * price;
  grid.feesUsdt += feeUsdt(price, grid.quantityPerGrid, costs.makerFeeRate);
  grid.empty += 1;
  grid.fills += 1;
}

/** Llena las compras que un movimiento hasta `low` atraviesa (nivel > low). */
function fillBuysDownTo(grid: Draft, low: number, costs: Costs): void {
  while (grid.empty > 0 && levelAt(grid, grid.empty - 1) > low) fillBuy(grid, costs);
}

/** Llena las ventas que un movimiento hasta `high` atraviesa (nivel < high). */
function fillSellsUpTo(grid: Draft, high: number, costs: Costs): void {
  while (grid.empty < grid.levels.length - 1 && levelAt(grid, grid.empty + 1) < high) fillSell(grid, costs);
}

/** Salida de la posición dentro de un recorrido: motivo y precio de referencia, antes del deslizamiento. */
interface Exit {
  reason: ExitReason;
  price: number;
}

/**
 * Recorre los puntos de una vela. En un tramo que baja llena las compras atravesadas y, si toca el stop bottom,
 * sale ahí; el tramo que sube es el espejo con el stop top. Si la vela abre fuera de un stop, llena lo que
 * atraviesa hasta él y sale en la apertura.
 */
function walkPath(grid: Draft, points: readonly number[], costs: Costs): Exit | null {
  const [open] = points;
  if (open === undefined) return null;
  if (open <= grid.stopBottomPrice) {
    fillBuysDownTo(grid, open, costs);
    return { reason: 'stop_bottom', price: open };
  }
  if (open >= grid.stopTopPrice) {
    fillSellsUpTo(grid, open, costs);
    return { reason: 'stop_top', price: open };
  }
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1] ?? open;
    const to = points[i] ?? open;
    if (to < from) {
      fillBuysDownTo(grid, to, costs);
      if (to <= grid.stopBottomPrice) return { reason: 'stop_bottom', price: grid.stopBottomPrice };
    } else if (to > from) {
      fillSellsUpTo(grid, to, costs);
      if (to >= grid.stopTopPrice) return { reason: 'stop_top', price: grid.stopTopPrice };
    }
  }
  return null;
}

/** Cierra todo a mercado a `price` (deslizamiento en contra y comisión taker) y arma el resultado. */
function closePosition(grid: GridPosition, price: number, reason: ExitReason, costs: Costs, closedAt: number): ClosedPosition {
  const quantity = signedQuantity(grid);
  const exitPrice = quantity === 0 ? price : marketFillPrice(quantity > 0 ? 'sell' : 'buy', price, costs.slippageRate);
  const feesUsdt = grid.feesUsdt + feeUsdt(exitPrice, quantity, costs.takerFeeRate);
  const grossPnlUsdt = grid.cash + quantity * exitPrice;
  return {
    strategy: 'grid',
    symbol: grid.symbol,
    side: 'neutral',
    openedAt: grid.openedAt,
    closedAt,
    exitReason: reason,
    exitPrice,
    riskUsdt: grid.riskUsdt,
    grossPnlUsdt,
    feesUsdt,
    fundingUsdt: grid.fundingUsdt,
    netPnlUsdt: grossPnlUsdt - feesUsdt + grid.fundingUsdt,
    filledOrders: grid.fills,
    totalOrders: grid.levels.length - 1,
    cycles: grid.cycles,
  };
}

/** Resultado de un recorrido: sigue abierta (con su estado) o cerrada, y el patrimonio con el que se compara. */
interface PathOutcome {
  result: StepResult<GridPosition>;
  equity: number;
}

/** Corre un recorrido de la vela sobre una copia de `grid`. */
function simulatePath(grid: GridPosition, points: readonly number[], candle: SimCandle, costs: Costs): PathOutcome {
  const draft: Draft = { ...grid };
  const exit = walkPath(draft, points, costs);
  if (exit) {
    const closed = closePosition(draft, exit.price, exit.reason, costs, candle.closeTime + 1);
    return { result: { closed }, equity: closed.netPnlUsdt };
  }
  return { result: { position: draft }, equity: markGridToMarket(draft, candle.close) };
}

/**
 * Simula una vela de 1h con los dos recorridos posibles, O→H→L→C y O→L→H→C, y devuelve el de menor patrimonio al
 * final de la vela (si empatan, el primero). Cada intervalo entre niveles se cruza como mucho tres veces por
 * recorrido, así que hace como mucho un ciclo por vela.
 */
export function stepGrid(grid: GridPosition, candle: SimCandle, costs: Costs): StepResult<GridPosition> {
  const { open, high, low, close } = candle;
  const highFirst = simulatePath(grid, [open, high, low, close], candle, costs);
  const lowFirst = simulatePath(grid, [open, low, high, close], candle, costs);
  return lowFirst.equity < highFirst.equity ? lowFirst.result : highFirst.result;
}

/** Cobra o paga una fila de funding con la posición firmada que hay ahora (la larga paga con tasa positiva). */
export function applyGridFunding(grid: GridPosition, charge: FundingCharge): GridPosition {
  return { ...grid, fundingUsdt: grid.fundingUsdt + fundingPaymentUsdt(signedQuantity(grid), charge.markPrice, charge.rate) };
}

/** Cierre a mercado en la apertura de la vela (`out_of_range`, `adx_trend`): `closedAt = candle.openTime`. */
export function closeGridAtOpen(grid: GridPosition, candle: SimCandle, reason: ExitReason, costs: Costs): ClosedPosition {
  return closePosition(grid, candle.open, reason, costs, candle.openTime);
}

/** Cierre a mercado al cierre de la vela (`end_of_data`): `closedAt = candle.closeTime + 1`. */
export function closeGridAtClose(grid: GridPosition, candle: SimCandle, reason: ExitReason, costs: Costs): ClosedPosition {
  return closePosition(grid, candle.close, reason, costs, candle.closeTime + 1);
}

/**
 * Resultado neto no realizado a `price`: la caja de los llenados más la posición valuada a `price`, menos las
 * comisiones ya pagadas, más el funding acumulado. No descuenta la comisión de cierre.
 */
export function markGridToMarket(grid: GridPosition, price: number): number {
  return grid.cash + signedQuantity(grid) * price - grid.feesUsdt + grid.fundingUsdt;
}
