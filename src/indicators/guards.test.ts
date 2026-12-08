// Prueba los guardas de los indicadores: período inválido (0, negativo, decimal, NaN, Infinity) en cada
// indicador, stdDevs inválido en bollinger, y que `at` lance fuera de rango.
import { describe, expect, it } from 'vitest';
import { adx, atr, bollinger, ema, rsi } from './index.js';
import { assertPeriod, at } from './guards.js';

const values = Array.from({ length: 60 }, (_, i) => 100 + (i % 7));
const bars = values.map((close) => ({ high: close + 1, low: close - 1, close }));

const badPeriods = [0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY];

describe('período inválido en los indicadores', () => {
  it.each(badPeriods)('ema lanza RangeError con período %s', (p) => {
    expect(() => ema(values, p)).toThrow(RangeError);
  });
  it.each(badPeriods)('atr lanza RangeError con período %s', (p) => {
    expect(() => atr(bars, p)).toThrow(RangeError);
  });
  it.each(badPeriods)('adx lanza RangeError con período %s', (p) => {
    expect(() => adx(bars, p)).toThrow(RangeError);
  });
  it.each(badPeriods)('rsi lanza RangeError con período %s', (p) => {
    expect(() => rsi(values, p)).toThrow(RangeError);
  });
  it.each(badPeriods)('bollinger lanza RangeError con período %s', (p) => {
    expect(() => bollinger(values, p, 2)).toThrow(RangeError);
  });

  it('lanza también con lista vacía (el período se valida antes que los datos)', () => {
    expect(() => ema([], 0)).toThrow(RangeError);
    expect(() => rsi([], 2.5)).toThrow(RangeError);
  });

  it('el período 1 es válido', () => {
    expect(() => ema(values, 1)).not.toThrow();
    expect(() => atr(bars, 1)).not.toThrow();
    expect(() => adx(bars, 1)).not.toThrow();
    expect(() => rsi(values, 1)).not.toThrow();
    expect(() => bollinger(values, 1, 2)).not.toThrow();
  });
});

describe('bollinger: stdDevs inválido', () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('lanza RangeError con stdDevs %s', (s) => {
    expect(() => bollinger(values, 20, s)).toThrow(RangeError);
    expect(() => bollinger(values, 20, s)).toThrow(/stdDevs/);
  });

  it('acepta un stdDevs positivo chico', () => {
    expect(() => bollinger(values, 20, 0.5)).not.toThrow();
  });
});

describe('assertPeriod y at', () => {
  it('assertPeriod nombra el parámetro en el mensaje', () => {
    expect(() => assertPeriod(0, 'adxPeriod')).toThrow(/adxPeriod/);
  });

  it('at devuelve el elemento si existe, también un 0', () => {
    expect(at([5, 0], 0)).toBe(5);
    expect(at([5, 0], 1)).toBe(0);
  });

  it.each([2, -1, 1.5, Number.NaN])('at lanza RangeError con el índice %s fuera de rango', (i) => {
    expect(() => at([5, 0], i)).toThrow(RangeError);
  });

  it('at lanza con lista vacía', () => {
    expect(() => at([], 0)).toThrow(/fuera de rango/);
  });
});
