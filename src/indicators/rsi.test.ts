// Prueba el RSI de Wilder: cálculo a mano con período 3, bordes period/period+1, serie monótona y precio plano.
import { describe, expect, it } from 'vitest';
import { rsi } from './rsi.js';

// Cierres de un ejemplo resuelto a mano (período 3). Cambios: +1, -1, +2, -1, +2.
const closes = [10, 11, 10, 12, 11, 13];

describe('rsi', () => {
  it('coincide con el cálculo a mano de Wilder (período 3)', () => {
    // Primer valor (índice 3): ganancia media = (1+0+2)/3 = 1; pérdida media = (0+1+0)/3 = 1/3.
    //   RS = 3 -> RSI = 100 - 100/(1+3) = 75.
    // Índice 4 (cambio -1): ganancia = (1*2+0)/3 = 2/3; pérdida = (1/3*2+1)/3 = 5/9.
    //   RS = (2/3)/(5/9) = 1,2 -> RSI = 100 - 100/2,2 = 54,5454...
    // Índice 5 (cambio +2): ganancia = (2/3*2+2)/3 = 10/9; pérdida = (5/9*2+0)/3 = 10/27.
    //   RS = 3 -> RSI = 75.
    const out = rsi(closes, 3);
    expect(out[3]).toBeCloseTo(75, 6);
    expect(out[4]).toBeCloseTo(54.545454, 4);
    expect(out[5]).toBeCloseTo(75, 6);
  });

  it('el primer valor está en el índice period', () => {
    const out = rsi(closes, 3);
    expect(out).toHaveLength(closes.length);
    expect(Number.isNaN(out[2])).toBe(true);
    expect(Number.isNaN(out[3])).toBe(false);
  });

  it('con period datos todavía no hay RSI y con period+1 sí', () => {
    const up = Array.from({ length: 15 }, (_, i) => 1 + i);
    expect(rsi(up.slice(0, 14), 14).every(Number.isNaN)).toBe(true);
    const out = rsi(up, 14);
    expect(out).toHaveLength(15);
    expect(out[14]).toBe(100);
  });

  it('con lista vacía devuelve lista vacía', () => {
    expect(rsi([], 14)).toEqual([]);
  });

  it('una serie solo creciente da 100', () => {
    const up = Array.from({ length: 30 }, (_, i) => 10 + i);
    expect(rsi(up, 14).slice(14).every((v) => v === 100)).toBe(true);
  });

  it('una serie solo decreciente da 0', () => {
    const down = Array.from({ length: 30 }, (_, i) => 100 - i);
    expect(rsi(down, 14).slice(14).every((v) => v === 0)).toBe(true);
  });

  it('un precio plano da 50', () => {
    expect(rsi(new Array<number>(20).fill(5), 14).slice(14).every((v) => v === 50)).toBe(true);
  });

  it('calcula a mano con período 2', () => {
    // cambios +2 y -1: gan=1, pér=0,5 -> RS 2 -> 66,67; luego +1: gan=(1+1)/2=1, pér=0,25 -> RS 4 -> 80
    const out = rsi([10, 12, 11, 12], 2);
    expect(out[2]).toBeCloseTo(66.667, 3);
    expect(out[3]).toBeCloseTo(80, 6);
  });
});
