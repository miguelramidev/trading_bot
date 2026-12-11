// Prueba los formatos de números del panel de práctica (es-PY): precio, BTC, R, indicador, porcentaje (desde fracción) y conteo, con sus bordes.
import { describe, expect, it } from 'vitest';
import { formatBtc, formatCount, formatIndicator, formatPercent, formatPrice, formatR } from './numbers';

describe('formatPrice', () => {
  it('usa punto de miles y coma decimal con 2 decimales', () => {
    expect(formatPrice(67250)).toBe('67.250,00');
    expect(formatPrice(1426.5)).toBe('1.426,50');
  });
  it('agrupa también los números de 4 cifras', () => {
    expect(formatPrice(1426)).toBe('1.426,00');
  });
  it('muestra el cero y los negativos', () => {
    expect(formatPrice(0)).toBe('0,00');
    expect(formatPrice(-1234.5)).toBe('-1.234,50');
  });
  it('redondea la mitad hacia afuera', () => {
    expect(formatPrice(0.125)).toBe('0,13');
    expect(formatPrice(-0.125)).toBe('-0,13');
  });
  it('agrupa números muy grandes', () => {
    expect(formatPrice(1234567890123.45)).toBe('1.234.567.890.123,45');
  });
  it('no lanza con NaN ni infinito y no muestra undefined ni null', () => {
    for (const v of [NaN, Infinity, -Infinity]) {
      const text = formatPrice(v);
      expect(typeof text).toBe('string');
      expect(text).not.toMatch(/undefined|null/);
    }
  });
});

describe('formatBtc', () => {
  it('usa 4 decimales', () => {
    expect(formatBtc(0.5)).toBe('0,5000');
    expect(formatBtc(0)).toBe('0,0000');
    expect(formatBtc(1234.56789)).toBe('1.234,5679');
  });
});

describe('formatR', () => {
  it('muestra el signo explícito en ganancias y pérdidas', () => {
    expect(formatR(1.92)).toBe('+1,92 R');
    expect(formatR(-1.04)).toBe('-1,04 R');
  });
  it('el cero lleva el signo más', () => {
    expect(formatR(0)).toBe('+0,00 R');
  });
  it('redondea la mitad hacia afuera', () => {
    expect(formatR(0.125)).toBe('+0,13 R');
    expect(formatR(-0.125)).toBe('-0,13 R');
  });
  it('agrupa miles', () => {
    expect(formatR(12345.6)).toBe('+12.345,60 R');
  });
  it('no lanza con NaN', () => {
    expect(formatR(NaN)).toMatch(/R$/);
  });
});

describe('formatIndicator', () => {
  it('usa 1 decimal', () => {
    expect(formatIndicator(41.23)).toBe('41,2');
    expect(formatIndicator(0)).toBe('0,0');
    expect(formatIndicator(100)).toBe('100,0');
  });
  it('redondea la mitad hacia afuera', () => {
    expect(formatIndicator(41.25)).toBe('41,3');
  });
});

describe('formatPercent', () => {
  it('recibe una fracción y la muestra como porcentaje', () => {
    expect(formatPercent(-0.0052)).toBe('-0,52%');
    expect(formatPercent(0.015)).toBe('1,50%');
    expect(formatPercent(1)).toBe('100,00%');
  });
  it('muestra el cero', () => {
    expect(formatPercent(0)).toBe('0,00%');
  });
  it('agrupa porcentajes muy grandes', () => {
    expect(formatPercent(12.3456)).toBe('1.234,56%');
  });
});

describe('formatCount', () => {
  it('agrupa miles, también los de 4 cifras', () => {
    expect(formatCount(1426)).toBe('1.426');
    expect(formatCount(1234567)).toBe('1.234.567');
    expect(formatCount(999)).toBe('999');
  });
  it('muestra el cero y los negativos', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(-1426)).toBe('-1.426');
  });
  it('redondea los decimales a entero', () => {
    expect(formatCount(2.5)).toBe('3');
  });
});
