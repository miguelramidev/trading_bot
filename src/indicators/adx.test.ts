// Prueba el ADX de Wilder: cálculo a mano, tendencia pura, precio plano y el límite 2*period-1 vs 2*period.
import { describe, expect, it } from 'vitest';
import { adx } from './adx.js';
import type { HlcBar } from './atr.js';

const rising = (n: number): HlcBar[] => Array.from({ length: n }, (_, i) => ({ high: i + 1, low: i, close: i + 0.5 }));

describe('adx', () => {
  it('calcula a mano con período 2', () => {
    const bars: HlcBar[] = [
      { high: 10, low: 8, close: 9 },
      { high: 12, low: 9, close: 11 }, // +DM 2, -DM 0, TR 3
      { high: 11, low: 8, close: 9 }, // +DM 0, -DM 1, TR 3  -> DX = 33,33
      { high: 13, low: 10, close: 12 }, // +DM 2, -DM 0, TR 4 -> suavizados 7 / 3 / 0,5 -> DX = 71,43
      { high: 13, low: 11, close: 12 }, // sin movimiento, TR 2 -> DX = 71,43
    ];
    const out = adx(bars, 2);
    expect(out.slice(0, 3).every(Number.isNaN)).toBe(true);
    expect(out[3]).toBeCloseTo(52.381, 3); // (33,33 + 71,43) / 2
    expect(out[4]).toBeCloseTo(61.905, 3); // (52,381 + 71,43) / 2
  });

  it('el primer ADX está en 2*period-1 (no antes)', () => {
    const out = adx(rising(28), 14);
    expect(Number.isNaN(out[26])).toBe(true);
    expect(Number.isNaN(out[27])).toBe(false);
  });

  it('con 2*period-1 velas todavía no hay ADX y con 2*period sí', () => {
    expect(adx(rising(27), 14).every(Number.isNaN)).toBe(true);
    const out = adx(rising(28), 14);
    expect(out).toHaveLength(28);
    expect(Number.isNaN(out[27])).toBe(false);
  });

  it('con menos velas que el período devuelve todo NaN del mismo largo', () => {
    const out = adx([{ high: 2, low: 1, close: 1.5 }], 14);
    expect(out).toHaveLength(1);
    expect(out.every(Number.isNaN)).toBe(true);
  });

  it('con lista vacía devuelve lista vacía', () => {
    expect(adx([], 14)).toEqual([]);
  });

  it('con una tendencia pura alcista da 100', () => {
    expect(adx(rising(40), 14)[39]).toBeCloseTo(100, 6);
  });

  it('con una tendencia pura bajista también da 100', () => {
    const bars = Array.from({ length: 40 }, (_, i) => ({ high: 100 - i, low: 99 - i, close: 99.5 - i }));
    expect(adx(bars, 14)[39]).toBeCloseTo(100, 6);
  });

  it('con precio plano da 0, sin NaN ni división por cero', () => {
    const flat: HlcBar[] = Array.from({ length: 40 }, () => ({ high: 5, low: 5, close: 5 }));
    expect(adx(flat, 14).slice(27)).toEqual(new Array(13).fill(0));
  });

  it('se mantiene entre 0 y 100 en una serie con zigzag', () => {
    const bars = Array.from({ length: 80 }, (_, i) => {
      const c = 100 + Math.sin(i) * 5 + (i % 3);
      return { high: c + 1, low: c - 1, close: c };
    });
    for (const v of adx(bars, 14).slice(27)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(100);
    }
  });
});
