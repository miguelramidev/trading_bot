// Prueba el estadístico t y el tamaño de muestra (TB-29) con valores armados a mano y resultados calculados aparte.
import { describe, expect, it } from 'vitest';
import { assessSignificance, resultsInR } from './significance.js';
import type { ClosedTrade } from './types.js';

const opts = { minTStatistic: 3, powerZ: 0.84, negligibleSpreadFactor: 100, minTrades: 30 };
const few = { ...opts, minTrades: 1 };

function trade(netPnlUsdt: number, riskUsdt: number): ClosedTrade {
  return {
    id: 't',
    strategy: 'dca',
    symbol: 'SOLUSDT',
    side: 'long',
    openedAt: 0,
    closedAt: 1,
    capitalAtOpen: 20,
    riskUsdt,
    grossPnlUsdt: netPnlUsdt,
    feesUsdt: 0,
    fundingUsdt: 0,
    netPnlUsdt,
    exitReason: 'take_profit',
    taken: true,
  };
}

describe('assessSignificance', () => {
  it('calcula t = media / (desvío / raíz de n) con el desvío muestral', () => {
    // media 2, desvío muestral 1, n 3: t = 2 / (1 / raíz de 3) = 3,4641
    const result = assessSignificance([1, 2, 3], opts);
    expect(result.n).toBe(3);
    expect(result.mean).toBe(2);
    expect(result.t).toBeCloseTo(3.4641, 4);
  });

  it('es concluyente solo con t sobre el umbral, n >= mínimo de operaciones y n >= operaciones necesarias', () => {
    // 40 valores, media 1, desvío ~0,5: t alto, necesarias ~4
    const values = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? 0.5 : 1.5));
    const big = assessSignificance(values, opts);
    expect(big.t).toBeGreaterThan(3);
    expect(big.conclusive).toBe(true);
    expect(assessSignificance(values, { ...opts, minTrades: 41 }).conclusive).toBe(false);
  });

  it('con pocas operaciones un t alto no es concluyente', () => {
    const r = assessSignificance([1, 2, 3], opts);
    expect(r.t).toBeGreaterThan(3);
    expect(r.conclusive).toBe(false);
    // aun sin mínimo de operaciones, n = 3 no alcanza para las 4 necesarias
    expect(assessSignificance([1, 2, 3], few).conclusive).toBe(false);
    expect(assessSignificance([1, 1.001], opts).conclusive).toBe(false);
  });

  it('un desvío de redondeo se trata como 0', () => {
    expect(assessSignificance([0.1, 0.1, 0.1], opts)).toEqual({ n: 3, mean: expect.closeTo(0.1, 10) as number, t: null, conclusive: false, tradesNeeded: null });
  });

  it('con valores no finitos no calcula t ni operaciones necesarias', () => {
    const r = assessSignificance([1, Infinity, 2], opts);
    expect(r.t).toBeNull();
    expect(r.tradesNeeded).toBeNull();
    expect(r.conclusive).toBe(false);
    expect(assessSignificance([1, NaN, 2], opts).t).toBeNull();
  });

  it('calcula las operaciones necesarias con (3 + 0,84)² · (σ/μ)² redondeado hacia arriba', () => {
    // (3,84)² = 14,7456; (σ/μ)² = 0,25 -> 3,6864 -> 4
    expect(assessSignificance([1, 2, 3], opts).tradesNeeded).toBe(4);
    // σ = 1, μ = 0,1 -> 14,7456 · 100 = 1474,56 -> 1475
    const values = [1.1, -0.9, 1.1, -0.9, 1.1, -0.9];
    const r = assessSignificance(values, opts);
    expect(r.mean).toBeCloseTo(0.1, 10);
    const sd = Math.sqrt(values.reduce((a, v) => a + (v - 0.1) ** 2, 0) / 5);
    expect(r.tradesNeeded).toBe(Math.ceil(14.7456 * (sd / 0.1) ** 2));
  });

  it('no es concluyente si t no supera el umbral', () => {
    expect(assessSignificance([1, 2, 3], { ...few, minTStatistic: 4 }).conclusive).toBe(false);
    expect(assessSignificance([1, -1, 1, -1, 2], opts).conclusive).toBe(false);
  });

  it('con menos de 2 operaciones no calcula t', () => {
    expect(assessSignificance([], opts)).toEqual({ n: 0, mean: 0, t: null, conclusive: false, tradesNeeded: null });
    expect(assessSignificance([5], opts)).toEqual({ n: 1, mean: 5, t: null, conclusive: false, tradesNeeded: null });
  });

  it('con desvío 0 no calcula t ni operaciones necesarias', () => {
    expect(assessSignificance([1, 1, 1], opts)).toEqual({ n: 3, mean: 1, t: null, conclusive: false, tradesNeeded: null });
  });

  it('con media negativa o cero: t <= 0, no concluyente y sin operaciones necesarias', () => {
    const negative = assessSignificance([-2, -1, -3], opts);
    expect(negative.t).toBeCloseTo(-3.4641, 4);
    expect(negative.conclusive).toBe(false);
    expect(negative.tradesNeeded).toBeNull();
    const zero = assessSignificance([1, -1, 1, -1], opts);
    expect(zero.t).toBeCloseTo(0, 10);
    expect(zero.tradesNeeded).toBeNull();
  });
});

describe('assessSignificance, ejemplo resuelto a mano y bordes', () => {
  it('con 1, 2, 3, 4, 5: media 3, desvío 1,5811, t 4,2426 y 5 operaciones necesarias', () => {
    // desvíos al cuadrado: 4+1+0+1+4 = 10; varianza 10/4 = 2,5; t = 3 / (1,5811 / 2,2361) = 4,2426; 14,7456 · 2,5 / 9 = 4,096 -> 5
    const r = assessSignificance([1, 2, 3, 4, 5], few);
    expect(r.n).toBe(5);
    expect(r.mean).toBe(3);
    expect(r.t).toBeCloseTo(4.2426, 4);
    expect(r.conclusive).toBe(true);
    expect(r.tradesNeeded).toBe(5);
  });

  it('t igual al umbral no es concluyente (exige t mayor)', () => {
    // [2, 1]: media 1,5, desvío 0,7071, n 2 -> t = 3 (a mano)
    const r = assessSignificance([2, 1], opts);
    expect(r.t).toBeCloseTo(3, 10);
    expect(assessSignificance([2, 1], { ...few, minTStatistic: r.t ?? 0 }).conclusive).toBe(false);
  });

  it('con valores no finitos no declara ventaja real ni devuelve NaN en las operaciones necesarias', () => {
    for (const bad of [[1, Number.NaN, 2], [1, Number.POSITIVE_INFINITY, 2], [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY]]) {
      const r = assessSignificance(bad, opts);
      expect(r.conclusive).toBe(false);
      expect(Number.isNaN(r.tradesNeeded)).toBe(false);
    }
  });
});

describe('resultsInR', () => {
  it('divide el neto por el riesgo y ignora las operaciones sin riesgo positivo', () => {
    expect(resultsInR([trade(1, 2), trade(-3, 1), trade(5, 0)])).toEqual([0.5, -3]);
  });

  it('ignora riesgo negativo o NaN y con lista vacía devuelve vacío', () => {
    expect(resultsInR([trade(1, -2), trade(1, Number.NaN)])).toEqual([]);
    expect(resultsInR([])).toEqual([]);
  });
});
