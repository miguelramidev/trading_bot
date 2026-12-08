// Prueba el ATR de Wilder y el rango verdadero: cálculo a mano, gaps, bordes de largo y precio plano.
import { describe, expect, it } from 'vitest';
import { atr, trueRange, type HlcBar } from './atr.js';

const bars: HlcBar[] = [
  { high: 10, low: 8, close: 9 }, // TR = 2 (la primera usa solo high-low)
  { high: 11, low: 9, close: 10 }, // TR = max(2, 2, 0) = 2
  { high: 13, low: 10, close: 12 }, // TR = max(3, 3, 0) = 3
  { high: 12, low: 11, close: 11 }, // TR = max(1, 0, 1) = 1
  { high: 16, low: 14, close: 15 }, // gap alcista: TR = max(2, 5, 3) = 5
];

describe('trueRange', () => {
  it('la primera vela usa solo high - low', () => {
    expect(trueRange(bars, 0)).toBe(2);
  });

  it('incluye el gap contra el cierre anterior', () => {
    expect(trueRange(bars, 4)).toBe(5);
  });

  it('con gap bajista usa |low - cierre anterior|', () => {
    const down: HlcBar[] = [
      { high: 20, low: 18, close: 19 },
      { high: 14, low: 12, close: 13 },
    ];
    expect(trueRange(down, 1)).toBe(7);
  });
});

describe('atr', () => {
  it('calcula a mano con Wilder, período 3', () => {
    const out = atr(bars, 3);
    // primero: (2+2+3)/3 = 2,3333; luego (prev*2+tr)/3: 1,8889 y 2,9259
    expect(out[2]).toBeCloseTo(2.3333, 4);
    expect(out[3]).toBeCloseTo(1.8889, 4);
    expect(out[4]).toBeCloseTo(2.9259, 4);
  });

  it('deja NaN antes de period-1 y mantiene el largo', () => {
    const out = atr(bars, 3);
    expect(out).toHaveLength(5);
    expect(out.slice(0, 2).every(Number.isNaN)).toBe(true);
  });

  it('con menos velas que el período devuelve todo NaN del mismo largo', () => {
    const out = atr(bars.slice(0, 2), 3);
    expect(out).toHaveLength(2);
    expect(out.every(Number.isNaN)).toBe(true);
  });

  it('con exactamente period velas da un solo valor', () => {
    const out = atr(bars.slice(0, 3), 3);
    expect(out[2]).toBeCloseTo(2.3333, 4);
  });

  it('con lista vacía devuelve lista vacía', () => {
    expect(atr([], 14)).toEqual([]);
  });

  it('con precio plano es 0', () => {
    const flat: HlcBar[] = Array.from({ length: 6 }, () => ({ high: 5, low: 5, close: 5 }));
    expect(atr(flat, 3).slice(2)).toEqual([0, 0, 0, 0]);
  });
});
