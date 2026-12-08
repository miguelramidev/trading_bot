// Prueba las bandas de Bollinger: ejemplo clásico a mano (desvío poblacional), ancho, media 0 y bordes de largo.
import { describe, expect, it } from 'vitest';
import { bollinger } from './bollinger.js';

describe('bollinger', () => {
  it('calcula el ejemplo clásico: media 5, desvío poblacional 2', () => {
    const b = bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8, 2);
    expect(b.middle[7]).toBe(5);
    expect(b.upper[7]).toBe(9);
    expect(b.lower[7]).toBe(1);
    expect(b.width[7]).toBeCloseTo(1.6, 10); // (9-1)/5
  });

  it('usa una ventana móvil y deja NaN antes de period-1', () => {
    const b = bollinger([1, 2, 3, 4], 3, 2);
    for (const series of [b.middle, b.upper, b.lower, b.width]) {
      expect(series).toHaveLength(4);
      expect(series.slice(0, 2).every(Number.isNaN)).toBe(true);
    }
    expect(b.middle[2]).toBe(2);
    expect(b.middle[3]).toBe(3);
    // desvío poblacional de 1,2,3 = raíz(2/3) = 0,8165
    expect(b.upper[2]).toBeCloseTo(3.633, 3);
  });

  it('con menos datos que el período devuelve todo NaN del mismo largo', () => {
    const b = bollinger([1, 2], 3, 2);
    expect(b.middle).toHaveLength(2);
    expect(b.width.every(Number.isNaN)).toBe(true);
  });

  it('con lista vacía devuelve series vacías', () => {
    expect(bollinger([], 20, 2)).toEqual({ middle: [], upper: [], lower: [], width: [] });
  });

  it('con precio plano el ancho es 0 y las bandas coinciden con la media', () => {
    const b = bollinger([5, 5, 5, 5], 3, 2);
    expect(b.width.slice(2)).toEqual([0, 0]);
    expect(b.upper[3]).toBe(5);
    expect(b.lower[3]).toBe(5);
  });

  it('con media 0 el ancho es NaN (no Infinity)', () => {
    const b = bollinger([-1, 0, 1], 3, 2);
    expect(b.middle[2]).toBe(0);
    expect(b.width[2]).toBeNaN();
    expect(b.upper[2]).toBeGreaterThan(0);
  });

  it('el multiplicador escala las bandas', () => {
    const one = bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8, 1);
    expect(one.upper[7]).toBe(7);
    expect(one.lower[7]).toBe(3);
  });
});
