// Prueba la regla de niveles del Grid neutral (`levels.ts`): redondeos al paso y al tick, piso y techo del rango, tope de grillas
// por separación, niveles redondeados, menor intervalo y ganancia por grilla. Los valores esperados están calculados a mano.
import { describe, expect, it } from 'vitest';
import type { GridConfig } from '../../config/grid.js';
import type { SymbolFilters } from '../../exchange/types.js';
import { maxGridsBySpacing, minInterval, profitPerGridRates, rangeBounds, roundedLevels, snapToNearestTick, snapToStep } from './levels.js';

const filters: SymbolFilters = { symbol: 'TESTUSDT', tickSize: 0.1, tickDecimals: 1, stepSize: 0.01, stepDecimals: 2, minQty: 0.01, minNotional: 5 };
const cents: SymbolFilters = { ...filters, tickSize: 0.01, tickDecimals: 2 };
const cfg = (minGridSpacing: number, maxGrids: number): GridConfig => ({ minGridSpacing, maxGrids }) as GridConfig;
const bar = (high: number, low: number) => ({ high, low, close: (high + low) / 2 });

describe('snapToStep', () => {
  it('baja al múltiplo del paso hacia abajo', () => {
    expect(snapToStep(100.07, 0.1, 1, 'down')).toBe(100);
  });
  it('sube al múltiplo del paso hacia arriba', () => {
    expect(snapToStep(100.07, 0.1, 1, 'up')).toBe(100.1);
  });
  it('deja igual un valor que ya está justo en el paso, en las dos direcciones', () => {
    expect(snapToStep(100.1, 0.1, 1, 'up')).toBe(100.1);
    expect(snapToStep(100.1, 0.1, 1, 'down')).toBe(100.1);
  });
  it('no pierde un paso por error de coma flotante hacia arriba (0.7 con paso 0.1)', () => {
    expect(snapToStep(0.1 * 7, 0.1, 1, 'up')).toBe(0.7);
    expect(snapToStep(0.1 + 0.2, 0.1, 1, 'up')).toBe(0.3);
  });
  it('no pierde un paso por error de coma flotante hacia abajo (0.57 con paso 0.01)', () => {
    expect(snapToStep(0.57, 0.01, 2, 'down')).toBe(0.57);
    expect(snapToStep(0.29999999999999993, 0.1, 1, 'down')).toBe(0.3);
  });
  it('un valor apenas por encima del paso sube al siguiente', () => {
    expect(snapToStep(100.11, 0.1, 1, 'up')).toBe(100.2);
  });
});

describe('snapToNearestTick', () => {
  it('redondea al tick más cercano', () => {
    expect(snapToNearestTick(100.04, 0.1, 1)).toBe(100);
    expect(snapToNearestTick(100.06, 0.1, 1)).toBe(100.1);
  });
  it('en el empate exacto sube (Math.round)', () => {
    expect(snapToNearestTick(2.5, 1, 0)).toBe(3);
    expect(snapToNearestTick(0.5, 1, 0)).toBe(1);
  });
  it('un valor que ya es múltiplo queda igual', () => {
    expect(snapToNearestTick(100.3, 0.1, 1)).toBe(100.3);
  });
});

describe('rangeBounds', () => {
  it('el piso baja al tick y el techo sube al tick', () => {
    const recent = [bar(101.02, 100.5), bar(100.8, 99.97), bar(100.9, 100.2)];
    expect(rangeBounds(recent, filters)).toEqual({ lower: 99.9, upper: 101.1 });
  });
  it('con una sola vela redondea hacia afuera', () => {
    expect(rangeBounds([bar(100.06, 100.04)], filters)).toEqual({ lower: 100, upper: 100.1 });
  });
  it('si el mínimo y el máximo ya están en el tick no los mueve', () => {
    expect(rangeBounds([bar(101, 100)], filters)).toEqual({ lower: 100, upper: 101 });
  });
});

describe('maxGridsBySpacing', () => {
  it('devuelve el cociente entero de (techo − piso) ÷ (techo × separación mínima)', () => {
    // (100 − 90) / (100 × 0.03) = 3,33 → 3
    expect(maxGridsBySpacing(90, 100, cfg(0.03, 50))).toBe(3);
  });
  it('un cociente exacto no pierde una grilla', () => {
    // 10 / (100 × 0.01) = 10
    expect(maxGridsBySpacing(90, 100, cfg(0.01, 50))).toBe(10);
  });
  it('no pierde una grilla por coma flotante (100 × 0.07 = 7.000000000000001)', () => {
    // (100 − 79) / 7 = 3 exacto
    expect(maxGridsBySpacing(79, 100, cfg(0.07, 50))).toBe(3);
  });
  it('no pasa de maxGrids', () => {
    // 50 / (100 × 0.001) = 500 → tope 50
    expect(maxGridsBySpacing(50, 100, cfg(0.001, 50))).toBe(50);
  });
  it('un rango más angosto que una separación da 0', () => {
    expect(maxGridsBySpacing(99.9, 100, cfg(0.01, 50))).toBe(0);
  });
});

describe('roundedLevels', () => {
  it('devuelve N+1 niveles, de piso a techo, cada uno redondeado al tick', () => {
    expect(roundedLevels(100, 0.333, 3, cents)).toEqual([100, 100.33, 100.67, 101]);
  });
  it('cada nivel es múltiplo del tick', () => {
    const levels = roundedLevels(99.9, 0.0777, 10, filters);
    expect(levels).toHaveLength(11);
    for (const level of levels) expect(Math.abs(level * 10 - Math.round(level * 10))).toBeLessThan(1e-9);
  });
  it('con 0 grillas devuelve solo el piso', () => {
    expect(roundedLevels(100, 1, 0, filters)).toEqual([100]);
  });
});

describe('minInterval', () => {
  it('devuelve el menor intervalo entre niveles vecinos', () => {
    expect(minInterval([1, 2, 4, 7])).toBe(1);
    expect(minInterval([10, 15, 17, 30])).toBe(2);
  });
  it('con dos niveles es su diferencia', () => {
    expect(minInterval([100, 103])).toBe(3);
  });
});

describe('profitPerGridRates', () => {
  it('calcula max contra el piso y min contra el techo, netos de comisión', () => {
    // max = 0.999 × (1/100) − 0.002 = 0.00799 ; min = 0.999 × (1/109) − 0.002 = 0.0071651376...
    const rates = profitPerGridRates(1, 100, 110, 0.001);
    expect(rates.max).toBeCloseTo(0.00799, 10);
    expect(rates.min).toBeCloseTo(0.0071651376, 9);
  });
  it('sin comisión es paso ÷ piso y paso ÷ (techo − paso)', () => {
    const rates = profitPerGridRates(2, 100, 120, 0);
    expect(rates.max).toBeCloseTo(0.02, 12);
    expect(rates.min).toBeCloseTo(2 / 118, 12);
  });
  it('con una comisión alta la ganancia por grilla es negativa', () => {
    expect(profitPerGridRates(0.1, 100, 110, 0.001).max).toBeLessThan(0);
  });
});
