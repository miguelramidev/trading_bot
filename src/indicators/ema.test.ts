// Prueba la EMA: valores de StockCharts (EMA 10), cálculo a mano, bordes de largo y datos inválidos.
import { describe, expect, it } from 'vitest';
import { ema } from './ema.js';

describe('ema', () => {
  it('coincide con el ejemplo de StockCharts (EMA de 10 días)', () => {
    const closes = [22.27, 22.19, 22.08, 22.17, 22.18, 22.13, 22.23, 22.43, 22.24, 22.29, 22.15, 22.39, 22.38, 22.61];
    const out = ema(closes, 10);
    expect(out[9]).toBeCloseTo(22.22, 2);
    expect(out[10]).toBeCloseTo(22.21, 2);
    expect(out[11]).toBeCloseTo(22.24, 2);
    expect(out[12]).toBeCloseTo(22.27, 2);
    expect(out[13]).toBeCloseTo(22.33, 2);
  });

  it('calcula a mano: período 3, alfa 0,5, arranca con la SMA', () => {
    // SMA(1,2,3)=2; luego 2+0,5*(4-2)=3; 3+0,5*(5-3)=4
    expect(ema([1, 2, 3, 4, 5], 3).slice(2)).toEqual([2, 3, 4]);
  });

  it('deja NaN antes de period-1 y mantiene el largo', () => {
    const out = ema([1, 2, 3, 4, 5], 3);
    expect(out).toHaveLength(5);
    expect(out.slice(0, 2).every(Number.isNaN)).toBe(true);
    expect(Number.isNaN(out[2])).toBe(false);
  });

  it('con menos datos que el período devuelve todo NaN del mismo largo', () => {
    const out = ema([1, 2], 3);
    expect(out).toHaveLength(2);
    expect(out.every(Number.isNaN)).toBe(true);
  });

  it('con exactamente period datos da un solo valor, la SMA', () => {
    const out = ema([2, 4, 6], 3);
    expect(out.slice(0, 2).every(Number.isNaN)).toBe(true);
    expect(out[2]).toBe(4);
  });

  it('con lista vacía devuelve lista vacía', () => {
    expect(ema([], 3)).toEqual([]);
  });

  it('con precio plano da ese mismo precio', () => {
    expect(ema([7, 7, 7, 7, 7, 7], 3).slice(2)).toEqual([7, 7, 7, 7]);
  });

  it('con período 1 sigue al precio', () => {
    expect(ema([3, 5, 4], 1)).toEqual([3, 5, 4]);
  });

  it('no modifica la entrada', () => {
    const input = [1, 2, 3, 4];
    ema(input, 2);
    expect(input).toEqual([1, 2, 3, 4]);
  });
});
