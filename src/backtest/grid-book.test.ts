// Prueba el libro del grid (`grid-book.ts`): una orden límite se llena solo si el precio la atraviesa, llenados en orden, ciclos,
// cantidad firmada, nivel más cercano, resultado a mercado con comisiones y funding, y los límites del libro. Valores calculados a mano.
import { describe, expect, it } from 'vitest';
import { bookPnl, fillBuysDownTo, fillSellsUpTo, nearestLevelIndex, signedQuantity, type GridBook } from './grid-book.js';
import type { Costs } from './types.js';

const COSTS: Costs = { makerFeeRate: 0.001, takerFeeRate: 0.002, slippageRate: 0 };
const TICK = 0.01;

const makeBook = (overrides: Partial<GridBook> = {}): GridBook => ({
  levels: [100, 101, 102, 103, 104],
  quantityPerGrid: 1,
  initialEmpty: 2,
  empty: 2,
  cash: 0,
  feesUsdt: 0,
  fundingUsdt: 0,
  fills: 0,
  cycles: 0,
  ...overrides,
});

describe('fillBuysDownTo', () => {
  it('no compra si el mínimo toca justo el nivel (low = nivel)', () => {
    const book = makeBook();
    fillBuysDownTo(book, 101, COSTS);
    expect(book.empty).toBe(2);
    expect(book.fills).toBe(0);
    expect(book.cash).toBe(0);
  });
  it('compra si el mínimo atraviesa el nivel (low = nivel − tick)', () => {
    const book = makeBook();
    fillBuysDownTo(book, 101 - TICK, COSTS);
    expect(book.empty).toBe(1);
    expect(book.fills).toBe(1);
    expect(book.cash).toBe(-101);
    expect(book.feesUsdt).toBeCloseTo(0.101, 12);
  });
  it('llena varios niveles de un tramo en orden, de arriba hacia abajo', () => {
    const book = makeBook();
    fillBuysDownTo(book, 99.5, COSTS);
    expect(book.empty).toBe(0);
    expect(book.fills).toBe(2);
    expect(book.cash).toBe(-(101 + 100));
    expect(book.feesUsdt).toBeCloseTo((101 + 100) * 0.001, 12);
  });
  it('sin compras cuando empty = 0, aunque el precio caiga a cero', () => {
    const book = makeBook({ empty: 0 });
    fillBuysDownTo(book, 0, COSTS);
    expect(book.empty).toBe(0);
    expect(book.fills).toBe(0);
    expect(book.cash).toBe(0);
  });
  it('un mínimo por encima del nivel de abajo no llena nada', () => {
    const book = makeBook();
    fillBuysDownTo(book, 105, COSTS);
    expect(book.fills).toBe(0);
  });
  it('multiplica por la cantidad por grilla', () => {
    const book = makeBook({ quantityPerGrid: 2.5 });
    fillBuysDownTo(book, 100.5, COSTS);
    expect(book.cash).toBe(-252.5);
    expect(book.feesUsdt).toBeCloseTo(252.5 * 0.001, 12);
  });
});

describe('fillSellsUpTo', () => {
  it('no vende si el máximo toca justo el nivel (high = nivel)', () => {
    const book = makeBook();
    fillSellsUpTo(book, 103, COSTS);
    expect(book.empty).toBe(2);
    expect(book.fills).toBe(0);
  });
  it('vende si el máximo atraviesa el nivel (high = nivel + tick)', () => {
    const book = makeBook();
    fillSellsUpTo(book, 103 + TICK, COSTS);
    expect(book.empty).toBe(3);
    expect(book.fills).toBe(1);
    expect(book.cash).toBe(103);
    expect(book.feesUsdt).toBeCloseTo(0.103, 12);
  });
  it('llena varios niveles de un tramo en orden, de abajo hacia arriba', () => {
    const book = makeBook({ initialEmpty: 0, empty: 0 });
    fillSellsUpTo(book, 102.5, COSTS);
    expect(book.empty).toBe(2);
    expect(book.fills).toBe(2);
    expect(book.cash).toBe(101 + 102);
  });
  it('sin ventas en el último nivel, aunque el precio se dispare', () => {
    const book = makeBook({ empty: 4 });
    fillSellsUpTo(book, 1e9, COSTS);
    expect(book.empty).toBe(4);
    expect(book.fills).toBe(0);
    expect(book.cash).toBe(0);
  });
  it('se detiene en el último nivel aunque el precio pase de todos', () => {
    const book = makeBook();
    fillSellsUpTo(book, 1e9, COSTS);
    expect(book.empty).toBe(4);
    expect(book.fills).toBe(2);
    expect(book.cash).toBe(103 + 104);
  });
});

describe('cycles', () => {
  it('no cuenta los llenados que se alejan del origen', () => {
    const book = makeBook();
    fillBuysDownTo(book, 99.5, COSTS);
    expect(book.fills).toBe(2);
    expect(book.cycles).toBe(0);
    const up = makeBook();
    fillSellsUpTo(up, 1e9, COSTS);
    expect(up.cycles).toBe(0);
  });
  it('cuenta cada llenado que vuelve hacia el lado de origen', () => {
    const book = makeBook();
    fillBuysDownTo(book, 99.5, COSTS); // empty 0, a dos grillas del origen
    fillSellsUpTo(book, 102.5, COSTS); // vende 101 y 102: vuelve hasta empty 2
    expect(book.empty).toBe(2);
    expect(book.cycles).toBe(2);
  });
  it('en corto: comprar de vuelta desde arriba también cuenta', () => {
    const book = makeBook();
    fillSellsUpTo(book, 103.5, COSTS); // vende 103 → empty 3, se aleja
    expect(book.cycles).toBe(0);
    fillBuysDownTo(book, 101.5, COSTS); // compra 102 → empty 2, vuelve al origen
    expect(book.empty).toBe(2);
    expect(book.cycles).toBe(1);
  });
  it('en el origen exacto un llenado no cuenta ciclo', () => {
    const book = makeBook();
    fillBuysDownTo(book, 100.99, COSTS);
    expect(book.cycles).toBe(0);
  });
});

describe('signedQuantity', () => {
  it('es positiva en largo (el nivel vacío bajó)', () => {
    expect(signedQuantity(makeBook({ quantityPerGrid: 2, initialEmpty: 3, empty: 1 }))).toBe(4);
  });
  it('es negativa en corto (el nivel vacío subió)', () => {
    expect(signedQuantity(makeBook({ quantityPerGrid: 2, initialEmpty: 3, empty: 5 }))).toBe(-4);
  });
  it('es cero en el origen', () => {
    expect(signedQuantity(makeBook({ quantityPerGrid: 2, initialEmpty: 3, empty: 3 }))).toBe(0);
  });
});

describe('nearestLevelIndex', () => {
  const levels = [100, 101, 102];
  it('elige el nivel más cercano', () => {
    expect(nearestLevelIndex(levels, 101.4)).toBe(1);
    expect(nearestLevelIndex(levels, 101.6)).toBe(2);
  });
  it('en el empate elige el nivel de abajo', () => {
    expect(nearestLevelIndex(levels, 101.5)).toBe(1);
    expect(nearestLevelIndex(levels, 100.5)).toBe(0);
  });
  it('fuera de la grilla elige el extremo', () => {
    expect(nearestLevelIndex(levels, 50)).toBe(0);
    expect(nearestLevelIndex(levels, 500)).toBe(2);
  });
});

describe('bookPnl', () => {
  it('suma caja y posición a mercado, resta comisiones y suma funding', () => {
    const book = makeBook();
    fillBuysDownTo(book, 100.99, COSTS); // compra 1 a 101: cash −101, fee 0.101, largo 1
    book.fundingUsdt = -0.5;
    // −101 + 1 × 103 − 0.101 − 0.5 = 1.399
    expect(bookPnl(book, 103)).toBeCloseTo(1.399, 10);
  });
  it('un ciclo completo gana la grilla menos las dos comisiones', () => {
    const book = makeBook();
    fillBuysDownTo(book, 100.99, COSTS); // compra a 101
    fillSellsUpTo(book, 102.01, COSTS); // vende a 102, vuelve al origen
    // caja −101 + 102 = 1 ; comisiones 0.101 + 0.102 = 0.203 ; posición 0
    expect(book.cycles).toBe(1);
    expect(bookPnl(book, 150)).toBeCloseTo(0.797, 10);
  });
  it('un libro sin llenados vale cero a cualquier precio', () => {
    expect(bookPnl(makeBook(), 123)).toBe(0);
  });
  it('un corto pierde si el precio sube', () => {
    const book = makeBook();
    fillSellsUpTo(book, 103.5, COSTS); // vende 1 a 103: cash +103, fee 0.103, corto 1
    // 103 − 1 × 110 − 0.103 = −7.103
    expect(bookPnl(book, 110)).toBeCloseTo(-7.103, 10);
  });
});
