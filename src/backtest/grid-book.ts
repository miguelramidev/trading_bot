// Libro de órdenes de un grid neutral nivel por nivel: nivel vacío, llenados, caja y marca a mercado.
// Lo comparten el simulador del Grid de 4h (`grid-sim.ts`) y el del grid de 1h. Extraído de `grid-sim.ts` sin cambiar su lógica.
// Una orden límite se llena solo si el precio la atraviesa. Funciones puras: sin red, base, reloj ni logs.
import { feeUsdt } from './costs.js';
import type { Costs } from './types.js';

/** Estado del libro: la grilla, qué nivel está vacío y lo acumulado por los llenados. Se reemplaza entero en cada paso. */
export interface GridBook {
  /** Los N+1 niveles del plan, de menor a mayor. */
  levels: readonly number[];
  quantityPerGrid: number;
  /** Índice del nivel vacío cuando se abrió (la posición era 0). */
  initialEmpty: number;
  /** Índice del nivel vacío ahora. La posición firmada es `quantityPerGrid × (initialEmpty − empty)`. */
  empty: number;
  /** Flujo de caja de los llenados (compras restan, ventas suman), sin comisiones ni funding. */
  cash: number;
  feesUsdt: number;
  fundingUsdt: number;
  fills: number;
  cycles: number;
}

/** Cantidad firmada: positiva si está larga, negativa si está corta. */
export function signedQuantity(book: GridBook): number {
  return book.quantityPerGrid * (book.initialEmpty - book.empty);
}

/** Índice del nivel más cercano a `price` (el de abajo si empata): el que Binance deja vacío al arrancar. */
export function nearestLevelIndex(levels: readonly number[], price: number): number {
  let best = 0;
  levels.forEach((level, index) => {
    if (Math.abs(level - price) < Math.abs((levels[best] ?? level) - price)) best = index;
  });
  return best;
}

/** Nivel `index`; los índices los acota quien llama. */
function levelAt(book: GridBook, index: number): number {
  const level = book.levels[index];
  if (level === undefined) throw new RangeError(`Nivel ${index} fuera de la grilla de ${book.levels.length} niveles.`);
  return level;
}

/** Llena la compra del nivel `empty − 1` (maker, a su precio): el nivel vacío baja uno. */
function fillBuy(book: GridBook, costs: Costs): void {
  const price = levelAt(book, book.empty - 1);
  if (book.empty > book.initialEmpty) book.cycles += 1;
  book.cash -= book.quantityPerGrid * price;
  book.feesUsdt += feeUsdt(price, book.quantityPerGrid, costs.makerFeeRate);
  book.empty -= 1;
  book.fills += 1;
}

/** Llena la venta del nivel `empty + 1` (maker, a su precio): el nivel vacío sube uno. */
function fillSell(book: GridBook, costs: Costs): void {
  const price = levelAt(book, book.empty + 1);
  if (book.empty < book.initialEmpty) book.cycles += 1;
  book.cash += book.quantityPerGrid * price;
  book.feesUsdt += feeUsdt(price, book.quantityPerGrid, costs.makerFeeRate);
  book.empty += 1;
  book.fills += 1;
}

/** Llena las compras que un movimiento hasta `low` atraviesa (nivel > low). Modifica `book`. */
export function fillBuysDownTo(book: GridBook, low: number, costs: Costs): void {
  while (book.empty > 0 && levelAt(book, book.empty - 1) > low) fillBuy(book, costs);
}

/** Llena las ventas que un movimiento hasta `high` atraviesa (nivel < high). Modifica `book`. */
export function fillSellsUpTo(book: GridBook, high: number, costs: Costs): void {
  while (book.empty < book.levels.length - 1 && levelAt(book, book.empty + 1) < high) fillSell(book, costs);
}

/**
 * Resultado neto no realizado a `price`: la caja de los llenados más la posición valuada a `price`, menos las
 * comisiones ya pagadas, más el funding acumulado. No descuenta la comisión de cierre.
 */
export function bookPnl(book: GridBook, price: number): number {
  return book.cash + signedQuantity(book) * price - book.feesUsdt + book.fundingUsdt;
}
