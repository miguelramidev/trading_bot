// Prueba los niveles del Futures DCA (TB-16): stop, precios de las órdenes DCA, take profit y órdenes armadas,
// con redondeo al tick en cada dirección, long y short, tick 0,01 y 0,1, y que coincidan con los de un plan real.
import { describe, expect, it } from 'vitest';
import { defaultRiskConfig } from '../../config/risk.js';
import { defaultDcaConfig } from '../../config/dca.js';
import type { SymbolFilters } from '../../exchange/types.js';
import { fourHourSeries, hourlySeries, mirror, solFilters } from '../../../tests/fixtures/dca/candles.js';
import { armDcaOrders, dcaLevels, dcaStopPrice, dcaTakeProfitPrice } from './levels.js';
import { buildDcaPlan } from './plan.js';
import type { DcaPlan } from './types.js';

const tick01 = solFilters;
const tick1: SymbolFilters = { ...solFilters, tickSize: 0.1, tickDecimals: 1 };

describe('dcaStopPrice', () => {
  it('long: referencia x (1 - SL%) redondeada hacia abajo (tick 0,01 y 0,1)', () => {
    // 155,85 * 0,93 = 144,9405 -> 144,94 ; 100,07 * 0,95 = 95,0665 -> 95,0
    expect(dcaStopPrice('long', 155.85, 0.07, tick01)).toBe(144.94);
    expect(dcaStopPrice('long', 100.07, 0.05, tick1)).toBe(95);
  });

  it('short: referencia x (1 + SL%) redondeada hacia arriba (tick 0,01 y 0,1)', () => {
    // 144,15 * 1,07 = 154,2405 -> 154,25 ; 100,07 * 1,05 = 105,0735 -> 105,1
    expect(dcaStopPrice('short', 144.15, 0.07, tick01)).toBe(154.25);
    expect(dcaStopPrice('short', 100.07, 0.05, tick1)).toBe(105.1);
  });

  it('un precio ya en el tick no se mueve', () => {
    expect(dcaStopPrice('long', 100, 0.05, tick01)).toBe(95);
    expect(dcaStopPrice('short', 100, 0.05, tick01)).toBe(105);
  });
});

describe('dcaLevels', () => {
  const fields = { priceDeviation: 0.015, stopLossPct: 0.05, maxDcaOrders: 3 };

  it('long con tick 0,01: las DCA bajan y se redondean hacia arriba', () => {
    // 100,03 x 0,985 = 98,52955 -> 98,53 ; x 0,97 = 97,0291 -> 97,03 ; x 0,955 = 95,52865 -> 95,53
    const levels = dcaLevels('long', 100.03, fields, tick01);
    expect(levels.dcaPrices).toEqual([98.53, 97.03, 95.53]);
    expect(levels.stopPrice).toBe(95.02); // 100,03 x 0,95 = 95,0285 -> abajo 95,02
  });

  it('short con tick 0,01: las DCA suben y se redondean hacia abajo', () => {
    // 101,53045 -> 101,53 ; 103,0309 -> 103,03 ; 104,53135 -> 104,53
    const levels = dcaLevels('short', 100.03, fields, tick01);
    expect(levels.dcaPrices).toEqual([101.53, 103.03, 104.53]);
    expect(levels.stopPrice).toBe(105.04); // 100,03 x 1,05 = 105,0315 -> arriba 105,04
  });

  it('long con tick 0,1', () => {
    const levels = dcaLevels('long', 100.03, fields, tick1);
    expect(levels.dcaPrices).toEqual([98.6, 97.1, 95.6]);
    expect(levels.stopPrice).toBe(95);
  });

  it('short con tick 0,1', () => {
    const levels = dcaLevels('short', 100.03, fields, tick1);
    expect(levels.dcaPrices).toEqual([101.5, 103, 104.5]);
    expect(levels.stopPrice).toBe(105.1);
  });

  it('maxDcaOrders 0 da lista vacía pero igual calcula el stop', () => {
    expect(dcaLevels('long', 100, { ...fields, maxDcaOrders: 0 }, tick01)).toEqual({ dcaPrices: [], stopPrice: 95 });
    expect(dcaLevels('short', 100, { ...fields, maxDcaOrders: 0 }, tick01)).toEqual({ dcaPrices: [], stopPrice: 105 });
  });

  it('la lista tiene n precios, ordenados de la más cercana a la más lejana', () => {
    const long = dcaLevels('long', 100, { ...fields, maxDcaOrders: 5 }, tick01).dcaPrices;
    const short = dcaLevels('short', 100, { ...fields, maxDcaOrders: 5 }, tick01).dcaPrices;
    expect(long).toEqual([98.5, 97, 95.5, 94, 92.5]);
    expect(short).toEqual([101.5, 103, 104.5, 106, 107.5]);
  });
});

describe('dcaTakeProfitPrice', () => {
  it('long: promedio x (1 + objetivo) al tick más cercano', () => {
    expect(dcaTakeProfitPrice('long', 150.004, 0.01, tick01)).toBe(151.5); // 151,50404
    expect(dcaTakeProfitPrice('long', 100.037, 0.01, tick01)).toBe(101.04); // 101,03737
    expect(dcaTakeProfitPrice('long', 100.037, 0.01, tick1)).toBe(101);
  });

  it('short: promedio x (1 - objetivo) al tick más cercano', () => {
    expect(dcaTakeProfitPrice('short', 150.004, 0.01, tick01)).toBe(148.5); // 148,50396
    expect(dcaTakeProfitPrice('short', 100.037, 0.01, tick01)).toBe(99.04); // 99,03663
    expect(dcaTakeProfitPrice('short', 100.037, 0.01, tick1)).toBe(99);
  });
});

describe('armDcaOrders', () => {
  it('arma base y DCA con cantidad = margen x apalancamiento / precio, truncada al stepSize', () => {
    // 10 x 3 / 150 = 0,2 ; 20 x 3 / 147 = 0,40816 -> 0,4
    const orders = armDcaOrders([10, 20], [150, 147], 3, tick01);
    expect(orders).toEqual([
      { kind: 'base', index: 0, price: 150, quantity: 0.2, notional: 30, margin: 10 },
      { kind: 'dca', index: 1, price: 147, quantity: 0.4, notional: 58.8, margin: 20 },
    ]);
  });

  it('sin márgenes no hay órdenes', () => {
    expect(armDcaOrders([], [], 3, tick01)).toEqual([]);
  });
});

describe('levels.ts coincide con un plan real de buildDcaPlan', () => {
  function planOf(side: 'long' | 'short'): DcaPlan {
    const long = side === 'long';
    const h1 = hourlySeries({ pullbackBars: 6 });
    const h4 = fourHourSeries();
    const result = buildDcaPlan(
      {
        regime: long ? 'tendencia_alcista' : 'tendencia_bajista',
        dailyTrend: long ? 'alcista' : 'bajista',
        candles1h: long ? h1 : mirror(h1),
        candles4h: long ? h4 : mirror(h4),
        capital: 200,
        filters: solFilters,
      },
      defaultDcaConfig,
      defaultRiskConfig,
    );
    if (result.status !== 'plan') throw new Error(`se esperaba plan y salió ${result.status}`);
    return result.plan;
  }

  it.each(['long', 'short'] as const)('%s: DCA 1..n y stop salen de dcaLevels sobre el precio de entrada del plan', (side) => {
    const plan = planOf(side);
    const levels = dcaLevels(side, plan.entryPrice, plan.binance, solFilters);
    expect(plan.orders.filter((o) => o.kind === 'dca').map((o) => o.price)).toEqual(levels.dcaPrices);
    expect(plan.stopPrice).toBe(levels.stopPrice);
    expect(levels.dcaPrices).toHaveLength(plan.dcaOrderCount);
  });

  it.each(['long', 'short'] as const)('%s: el take profit del plan sale de dcaTakeProfitPrice', (side) => {
    const plan = planOf(side);
    expect(plan.takeProfitPriceWorstCase).toBe(
      dcaTakeProfitPrice(side, plan.worstCaseAveragePrice, plan.binance.takeProfitTarget, solFilters),
    );
  });
});
