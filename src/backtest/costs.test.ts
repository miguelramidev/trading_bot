// Prueba los costos de ejecución del backtest (TB-16, parte 5): escala de costos, precio de llenado a mercado con
// deslizamiento en contra, comisión y funding con signo (el largo paga con tasa positiva; la cantidad 0 da 0, no -0).
import { describe, expect, it } from 'vitest';
import { feeUsdt, fundingPaymentUsdt, marketFillPrice, scaleCosts, sideSign } from './costs.js';

describe('scaleCosts', () => {
  it('multiplica comisiones y deslizamiento por el factor', () => {
    const base = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.001 };
    expect(scaleCosts(base, 2)).toEqual({ makerFeeRate: 0.0004, takerFeeRate: 0.001, slippageRate: 0.002 });
  });

  it('no modifica los costos originales y con factor 1 devuelve los mismos valores', () => {
    const base = Object.freeze({ makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.001 });
    expect(scaleCosts(base, 1)).toEqual(base);
    expect(base.takerFeeRate).toBe(0.0005);
  });
});

describe('marketFillPrice', () => {
  it('la compra a mercado paga más y la venta cobra menos', () => {
    expect(marketFillPrice('buy', 100, 0.001)).toBeCloseTo(100.1, 9);
    expect(marketFillPrice('sell', 100, 0.001)).toBeCloseTo(99.9, 9);
  });

  it('sin deslizamiento llena al precio', () => {
    expect(marketFillPrice('buy', 123.45, 0)).toBe(123.45);
    expect(marketFillPrice('sell', 123.45, 0)).toBe(123.45);
  });
});

describe('feeUsdt', () => {
  it('es precio x cantidad x tasa, siempre positiva', () => {
    expect(feeUsdt(100, 2, 0.0005)).toBeCloseTo(0.1, 9);
    expect(feeUsdt(100, -2, 0.0005)).toBeCloseTo(0.1, 9);
  });

  it('con cantidad 0 o tasa 0 no cobra', () => {
    expect(feeUsdt(100, 0, 0.0005)).toBe(0);
    expect(feeUsdt(100, 2, 0)).toBe(0);
  });
});

describe('sideSign', () => {
  it('+1 para el largo y -1 para el corto', () => {
    expect(sideSign('long')).toBe(1);
    expect(sideSign('short')).toBe(-1);
  });
});

describe('fundingPaymentUsdt', () => {
  it('el largo con tasa positiva paga (monto negativo)', () => {
    expect(fundingPaymentUsdt(2, 100, 0.0001)).toBeCloseTo(-0.02, 9);
  });

  it('el corto con tasa positiva cobra (monto positivo)', () => {
    expect(fundingPaymentUsdt(-2, 100, 0.0001)).toBeCloseTo(0.02, 9);
  });

  it('con tasa negativa se invierte: el largo cobra y el corto paga', () => {
    expect(fundingPaymentUsdt(2, 100, -0.0001)).toBeCloseTo(0.02, 9);
    expect(fundingPaymentUsdt(-2, 100, -0.0001)).toBeCloseTo(-0.02, 9);
  });

  it('la cantidad 0 da 0 y no -0', () => {
    expect(fundingPaymentUsdt(0, 100, 0.0001)).toBe(0);
    expect(fundingPaymentUsdt(0, 100, -0.0001)).toBe(0);
  });

  it('la tasa 0 da 0 y no -0, también con cantidad negativa', () => {
    expect(fundingPaymentUsdt(2, 100, 0)).toBe(0);
    expect(fundingPaymentUsdt(-2, 100, 0)).toBe(0);
  });
});
