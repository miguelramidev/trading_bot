// Simulador del grid de 1h con salida por PnL (TB-44; docs/design/TB-44-backtest-grid-1h-btc.md sección 5).
// Comparte con el Grid de 4h el libro de órdenes (`grid-book.ts`): una orden límite se llena solo si el precio la atraviesa.
// La salida no es por precio sino por el PnL total del grid (realizado neto de maker + no realizado + funding):
// stop si llega a -stopLossPct del capital del grid, take profit si llega a +takeProfitPct. Cada vela de 5m se recorre de
// las dos formas (O→H→L→C y O→L→H→C): el stop vale si lo toca cualquiera de los dos recorridos, el take profit solo si lo
// tocan los dos. Dentro de un recorrido la salida es exacta: el precio de cruce usa el inventario que había en ese sub-tramo. Funciones puras: sin red, base, reloj ni logs.
import type { HourlyGridPlan } from '../strategies/grid-hourly/types.js';
import { feeUsdt, fundingPaymentUsdt, marketFillPrice } from './costs.js';
import { bookPnl, fillBuysDownTo, fillSellsUpTo, nearestLevelIndex, signedQuantity, type GridBook } from './grid-book.js';
import type { Costs, ExitReason, FundingCharge, SimCandle } from './types.js';

/** Grid de 1h abierto. Estado entre velas: se reemplaza entero en cada paso. */
export interface HourlyGridPosition extends GridBook {
  strategy: 'grid1h';
  symbol: string;
  side: 'neutral';
  /** `openTime` de la vela de 5m donde se abrió. */
  openedAt: number;
  lowerPrice: number;
  upperPrice: number;
  gridCapitalUsdt: number;
  /** PnL total (negativo) en o por debajo del cual se sale. */
  stopLossUsdt: number;
  /** PnL total en o por encima del cual se sale. */
  takeProfitUsdt: number;
  /** 1R = `stopLossPct` × capital del grid. */
  riskUsdt: number;
}

/** Grid de 1h cerrado: lo que el motor necesita para armar el `ClosedTrade`. */
export interface HourlyGridClosed {
  strategy: 'grid1h';
  symbol: string;
  side: 'neutral';
  openedAt: number;
  /** En la apertura de la vela (`closeHourlyGridAtOpen`): `openTime`; en cualquier otro caso `closeTime + 1`. */
  closedAt: number;
  exitReason: ExitReason;
  /** Precio de salida, ya con el deslizamiento. */
  exitPrice: number;
  riskUsdt: number;
  grossPnlUsdt: number;
  /** Comisiones pagadas (positivas): maker de la grilla y taker de la salida. */
  feesUsdt: number;
  /** Con signo: positivo si se cobró. */
  fundingUsdt: number;
  /** Bruto − comisiones + funding. */
  netPnlUsdt: number;
  /** Neto ÷ `riskUsdt`. */
  rMultiple: number;
  filledOrders: number;
  /** Cantidad de grillas (intervalos). */
  totalOrders: number;
  cycles: number;
}

/** Resultado de abrir: abierto, o cancelado porque la apertura de la vela no cae estrictamente dentro del rango (decisión 4). */
export type OpenHourlyGridResult = { status: 'open'; position: HourlyGridPosition } | { status: 'cancelled'; note: 'openOutOfRange' };

/** Resultado de una vela: sigue abierto o se cerró. */
export type StepHourlyGridResult = { position: HourlyGridPosition } | { closed: HourlyGridClosed };

/** Posición de trabajo: el recorrido de una vela la modifica en una copia, nunca la que recibió. */
type Draft = { -readonly [K in keyof HourlyGridPosition]: HourlyGridPosition[K] };

/**
 * Abre el grid con la apertura de `candle` (la vela de 5m siguiente a la decisión): el nivel más cercano queda vacío,
 * compras abajo y ventas arriba, posición y caja en 0. No llena nada: `stepHourlyGrid` evalúa la misma vela.
 * Si la apertura es `≤ piso` o `≥ techo`, no abre.
 */
export function openHourlyGrid(plan: HourlyGridPlan, candle: SimCandle): OpenHourlyGridResult {
  if (candle.open <= plan.lowerPrice || candle.open >= plan.upperPrice) return { status: 'cancelled', note: 'openOutOfRange' };
  const initialEmpty = nearestLevelIndex(plan.levels, candle.open);
  const position: HourlyGridPosition = {
    strategy: 'grid1h',
    symbol: plan.symbol,
    side: 'neutral',
    openedAt: candle.openTime,
    levels: plan.levels,
    quantityPerGrid: plan.quantityPerGrid,
    initialEmpty,
    empty: initialEmpty,
    cash: 0,
    feesUsdt: 0,
    fundingUsdt: 0,
    fills: 0,
    cycles: 0,
    lowerPrice: plan.lowerPrice,
    upperPrice: plan.upperPrice,
    gridCapitalUsdt: plan.gridCapitalUsdt,
    stopLossUsdt: plan.stopLossUsdt,
    takeProfitUsdt: plan.takeProfitUsdt,
    riskUsdt: plan.riskUsdt,
  };
  return { status: 'open', position };
}

/** PnL total (sin descontar la salida) a `price`: caja + posición valuada − comisiones + funding. */
export function markHourlyGrid(position: HourlyGridPosition, price: number): number {
  return bookPnl(position, price);
}

/** Cobra o paga una fila de funding con la posición firmada que hay ahora (la larga paga con tasa positiva). */
export function applyHourlyGridFunding(position: HourlyGridPosition, charge: FundingCharge): HourlyGridPosition {
  return { ...position, fundingUsdt: position.fundingUsdt + fundingPaymentUsdt(signedQuantity(position), charge.markPrice, charge.rate) };
}

/** Cierra todo a mercado a `price`: deslizamiento en contra y comisión taker sobre la posición firmada. */
function closeAt(position: HourlyGridPosition, price: number, reason: ExitReason, costs: Costs, closedAt: number): HourlyGridClosed {
  const quantity = signedQuantity(position);
  const exitPrice = quantity === 0 ? price : marketFillPrice(quantity > 0 ? 'sell' : 'buy', price, costs.slippageRate);
  const feesUsdt = position.feesUsdt + feeUsdt(exitPrice, quantity, costs.takerFeeRate);
  const grossPnlUsdt = position.cash + quantity * exitPrice;
  const netPnlUsdt = grossPnlUsdt - feesUsdt + position.fundingUsdt;
  return {
    strategy: 'grid1h',
    symbol: position.symbol,
    side: 'neutral',
    openedAt: position.openedAt,
    closedAt,
    exitReason: reason,
    exitPrice,
    riskUsdt: position.riskUsdt,
    grossPnlUsdt,
    feesUsdt,
    fundingUsdt: position.fundingUsdt,
    netPnlUsdt,
    rMultiple: netPnlUsdt / position.riskUsdt,
    filledOrders: position.fills,
    totalOrders: position.levels.length - 1,
    cycles: position.cycles,
  };
}

/** Cierre a mercado en la apertura de la vela (`out_of_range`): `closedAt = candle.openTime`. */
export function closeHourlyGridAtOpen(position: HourlyGridPosition, candle: SimCandle, reason: ExitReason, costs: Costs): HourlyGridClosed {
  return closeAt(position, candle.open, reason, costs, candle.openTime);
}

/** Cierre a mercado al cierre de la vela (`end_of_data`): `closedAt = candle.closeTime + 1`. */
export function closeHourlyGridAtClose(position: HourlyGridPosition, candle: SimCandle, reason: ExitReason, costs: Costs): HourlyGridClosed {
  return closeAt(position, candle.close, reason, costs, candle.closeTime + 1);
}

/**
 * Primer precio de `[from, to]` (recorrido en ese sentido) donde el PnL total, con el inventario de ahora, cumple `reached`
 * respecto de `threshold`; `null` si no lo cumple en ningún punto del sub-tramo. El PnL es lineal en el precio (pendiente
 * `q`), así que alcanza con mirar los dos extremos. Si ya lo cumple en `from` (p. ej. por la comisión de un llenado), es `from`.
 */
function crossingPrice(book: GridBook, threshold: number, from: number, to: number, reached: (pnl: number) => boolean): number | null {
  if (reached(bookPnl(book, from))) return from;
  if (!reached(bookPnl(book, to))) return null;
  const price = (threshold - (book.cash - book.feesUsdt + book.fundingUsdt)) / signedQuantity(book);
  return Math.min(Math.max(price, Math.min(from, to)), Math.max(from, to));
}

/**
 * Próximo corte de un tramo `from → to`: el nivel que la orden vacía siguiente deja atrás (se llena si el precio lo
 * atraviesa estrictamente) o `null` si no hay ninguno antes de `to`. Entre cortes el inventario no cambia.
 */
function nextFillLevel(book: GridBook, from: number, to: number): number | null {
  if (to < from) {
    const level = book.empty > 0 ? book.levels[book.empty - 1] : undefined;
    return level !== undefined && level > to ? Math.min(level, from) : null;
  }
  const level = book.empty < book.levels.length - 1 ? book.levels[book.empty + 1] : undefined;
  return level !== undefined && level < to ? Math.max(level, from) : null;
}

/** Llena una sola orden (la del nivel que `nextFillLevel` devolvió) en el sentido del tramo. */
function fillOne(book: Draft, down: boolean, costs: Costs): void {
  if (down) fillBuysDownTo(book, book.levels[book.empty - 2] ?? -Infinity, costs);
  else fillSellsUpTo(book, book.levels[book.empty + 2] ?? Infinity, costs);
}

/** Umbral cruzado dentro de un recorrido: el precio de cruce y una copia del libro en ese momento. */
interface Hit {
  price: number;
  state: Draft;
}

/** Lo que un recorrido completo de la vela dejó: el primer stop, el primer take profit (si los hubo) y el estado final. */
interface PathResult {
  stop: Hit | null;
  takeProfit: Hit | null;
  /** Estado al cierre de la vela; solo vale si no hubo stop (el recorrido se corta en el stop). */
  end: Draft;
}

/**
 * Recorre `points` entero sobre una copia. Cada tramo se parte en sub-tramos en los niveles que llena; en cada uno mira, con
 * el inventario de ese sub-tramo, el primer precio donde el PnL total toca un umbral. El stop corta el recorrido; el take
 * profit se anota y el recorrido sigue (un stop posterior cuenta).
 */
function walkPath(position: HourlyGridPosition, points: readonly number[], costs: Costs): PathResult {
  const draft: Draft = { ...position };
  let stop: Hit | null = null;
  let takeProfit: Hit | null = null;
  for (let i = 1; i < points.length && stop === null; i++) {
    const to = points[i];
    const start = points[i - 1];
    if (start === undefined || to === undefined) continue;
    let cursor: number = start;
    while (stop === null && cursor !== to) {
      const level: number | null = nextFillLevel(draft, cursor, to);
      const next: number = level ?? to;
      if (takeProfit === null) {
        const price = crossingPrice(draft, draft.takeProfitUsdt, cursor, next, (pnl) => pnl >= draft.takeProfitUsdt);
        if (price !== null) takeProfit = { price, state: { ...draft } };
      }
      const stopPrice = crossingPrice(draft, draft.stopLossUsdt, cursor, next, (pnl) => pnl <= draft.stopLossUsdt);
      if (stopPrice !== null) stop = { price: stopPrice, state: { ...draft } };
      else if (level !== null) fillOne(draft, to < cursor, costs);
      cursor = next;
    }
  }
  return { stop, takeProfit, end: draft };
}

/** De dos salidas posibles, la de menor neto (la conservadora). */
function lowerNet(a: HourlyGridClosed, b: HourlyGridClosed): HourlyGridClosed {
  return b.netPnlUsdt < a.netPnlUsdt ? b : a;
}

/** Salida de la vela entera: el stop de cualquier recorrido, o el take profit si lo tocaron los dos; `null` si no hay. */
function candleExit(highFirst: PathResult, lowFirst: PathResult, closedAt: number, costs: Costs): HourlyGridClosed | null {
  const exitOf = (hit: Hit, reason: ExitReason): HourlyGridClosed => closeAt(hit.state, hit.price, reason, costs, closedAt);
  const stops = [highFirst.stop, lowFirst.stop].flatMap((hit) => (hit ? [exitOf(hit, 'stop')] : []));
  const [firstStop, secondStop] = stops;
  if (firstStop) return secondStop ? lowerNet(firstStop, secondStop) : firstStop;
  if (highFirst.takeProfit && lowFirst.takeProfit) {
    return lowerNet(exitOf(highFirst.takeProfit, 'take_profit'), exitOf(lowFirst.takeProfit, 'take_profit'));
  }
  return null;
}

/**
 * Salida en la apertura si el inventario de ahora ya cruzó un umbral: stop al precio de apertura; take profit al precio en
 * que el PnL llega a +takeProfitPct, sin la mejora del salto (decisión 2). `null` si no hay.
 */
function openingExit(position: HourlyGridPosition, candle: SimCandle, costs: Costs): HourlyGridClosed | null {
  const closedAt = candle.closeTime + 1;
  const pnl = bookPnl(position, candle.open);
  if (pnl <= position.stopLossUsdt) return closeAt(position, candle.open, 'stop', costs, closedAt);
  if (pnl >= position.takeProfitUsdt) {
    const quantity = signedQuantity(position);
    const price = quantity === 0 ? candle.open : (position.takeProfitUsdt - (position.cash - position.feesUsdt + position.fundingUsdt)) / quantity;
    return closeAt(position, price, 'take_profit', costs, closedAt);
  }
  return null;
}

/**
 * Simula una vela de 5m. Primero la apertura (si ya está más allá de un umbral, sale ahí). Después los dos recorridos
 * completos, `O→H→L→C` y `O→L→H→C`: stop si lo toca alguno, take profit si lo tocan los dos, siempre con el menor neto.
 * Sin salida, sigue con el estado del recorrido de menor patrimonio al cierre (si empatan, el primero).
 * Cada intervalo entre niveles se cruza como mucho tres veces por recorrido, así que hace como mucho un ciclo por vela.
 */
export function stepHourlyGrid(position: HourlyGridPosition, candle: SimCandle, costs: Costs): StepHourlyGridResult {
  const atOpen = openingExit(position, candle, costs);
  if (atOpen) return { closed: atOpen };
  const { open, high, low, close } = candle;
  const highFirst = walkPath(position, [open, high, low, close], costs);
  const lowFirst = walkPath(position, [open, low, high, close], costs);
  const exit = candleExit(highFirst, lowFirst, candle.closeTime + 1, costs);
  if (exit) return { closed: exit };
  return { position: bookPnl(lowFirst.end, close) < bookPnl(highFirst.end, close) ? lowFirst.end : highFirst.end };
}
