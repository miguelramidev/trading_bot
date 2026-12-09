// Prueba el simulador de Futures Grid neutral del backtest (TB-16, parte 5) con velas armadas a mano: nivel vacío
// inicial, llenado solo si el precio atraviesa el nivel, oscilación de varias velas (ciclos, caja, comisiones), el peor
// de los dos recorridos de la vela, stop bottom y stop top (sin y con salto, contra la pérdida máxima del plan),
// funding, cierres programados, patrimonio no realizado e inmutabilidad.
import { describe, expect, it } from 'vitest';
import { defaultRiskConfig } from '../config/risk.js';
import type { SymbolFilters } from '../exchange/types.js';
import { planGridNeutral, type GridPlan } from '../strategies/grid-neutral/plan.js';
import {
  applyGridFunding,
  closeGridAtClose,
  closeGridAtOpen,
  markGridToMarket,
  openGrid,
  stepGrid,
} from './grid-sim.js';
import type { ClosedPosition, Costs, GridPosition, SimCandle, StepResult } from './types.js';

const HOUR = 3_600_000;

const ZERO: Costs = { makerFeeRate: 0, takerFeeRate: 0, slippageRate: 0 };
/** Comisiones grandes y sin deslizamiento: se ven en los números. */
const FEES: Costs = { makerFeeRate: 0.001, takerFeeRate: 0.002, slippageRate: 0 };
/** Comisiones y deslizamiento reales. */
const REAL: Costs = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.001 };

const sol: SymbolFilters = {
  symbol: 'SOLUSDT',
  tickSize: 0.01,
  tickDecimals: 2,
  stepSize: 0.01,
  stepDecimals: 2,
  minQty: 0.01,
  minNotional: 5,
};

function candle(hour: number, open: number, high: number, low: number, close: number): SimCandle {
  return { openTime: hour * HOUR, closeTime: hour * HOUR + HOUR - 1, open, high, low, close };
}

/** Plan real del Grid: rango 148-152, 4 grillas de 0,04 SOL, stops 144 y 156 y pérdida máxima 0,917 USDT. */
function realPlan(): GridPlan {
  const bars = Array.from({ length: 60 }, () => ({ high: 152, low: 148, close: 150 }));
  const result = planGridNeutral({
    capital: 20,
    candles: bars,
    regime: {
      raw: 'lateral',
      confirmed: 'lateral',
      values: { close: 150, emaFast: 150, emaSlow: 150, adx: 15, bbWidth: 0.02, bbWidthMedian: 0.03 },
    },
    funding: { lastFundingRate: 0.0001 },
    filters: sol,
  });
  if (!result.ok) throw new Error(`rechazo inesperado: ${result.code}`);
  return result;
}

/** Plan a mano: niveles 90, 95, 100, 105, 110, 1 SOL por grilla, stops 85 y 115. */
function handPlan(): GridPlan {
  return {
    ...realPlan(),
    levels: [90, 95, 100, 105, 110],
    quantityPerGrid: 1,
    stopBottomPrice: 85,
    stopTopPrice: 115,
    maxLossUsdt: 20,
  };
}

function openAt(price: number): GridPosition {
  return openGrid(handPlan(), candle(0, price, price, price, price));
}

function expectOpen(result: StepResult<GridPosition>): GridPosition {
  if (!('position' in result)) throw new Error(`se esperaba una posición abierta y salió ${JSON.stringify(result)}`);
  return result.position;
}

function expectClosed(result: StepResult<GridPosition>): ClosedPosition {
  if (!('closed' in result)) throw new Error(`se esperaba un cierre y sigue abierta: ${JSON.stringify(result)}`);
  return result.closed;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

describe('openGrid: nivel vacío inicial', () => {
  it('deja vacío el nivel más cercano a la apertura y arranca en 0', () => {
    const position = openAt(100.3);
    expect(position.initialEmpty).toBe(2);
    expect(position.empty).toBe(2);
    expect(position).toMatchObject({
      strategy: 'grid',
      symbol: 'SOLUSDT',
      side: 'neutral',
      openedAt: 0,
      cash: 0,
      feesUsdt: 0,
      fundingUsdt: 0,
      fills: 0,
      cycles: 0,
      quantityPerGrid: 1,
      riskUsdt: 20,
    });
  });

  it('con empate entre dos niveles elige el de abajo', () => {
    // 97,5 está a 2,5 del 95 y del 100; 102,5 a 2,5 del 100 y del 105.
    expect(openAt(97.5).initialEmpty).toBe(1);
    expect(openAt(102.5).initialEmpty).toBe(2);
  });

  it('con el empate, la primera orden de la grilla es la venta del 100 y la compra del 90', () => {
    const sells = expectOpen(stepGrid(openAt(97.5), candle(1, 97.5, 100.5, 97, 98), ZERO));
    expect(sells.cash).toBe(100);
    expect(sells.empty).toBe(2);
    const buys = expectOpen(stepGrid(openAt(97.5), candle(1, 97.5, 98, 89, 92), ZERO));
    expect(buys.cash).toBe(-90);
  });

  it('una apertura fuera del rango deja vacío el nivel más cercano (el piso o el techo)', () => {
    expect(openAt(88).initialEmpty).toBe(0);
    expect(openAt(112).initialEmpty).toBe(4);
  });
});

describe('stepGrid: llenado de los niveles', () => {
  it('una vela que solo toca el nivel (low igual al nivel) no llena', () => {
    const position = expectOpen(stepGrid(openAt(100), candle(1, 100, 100.5, 95, 100), ZERO));
    expect(position.fills).toBe(0);
    expect(position.cash).toBe(0);
    expect(position.empty).toBe(2);
    const touchTop = expectOpen(stepGrid(openAt(100), candle(1, 100, 105, 99.5, 100), ZERO));
    expect(touchTop.fills).toBe(0);
  });

  it('una vela que atraviesa el nivel llena la compra a su precio', () => {
    const position = expectOpen(stepGrid(openAt(100), candle(1, 100, 100.5, 94.99, 94.99), ZERO));
    expect(position.fills).toBe(1);
    expect(position.cash).toBe(-95);
    expect(position.empty).toBe(1);
  });

  it('una vela que atraviesa varios niveles llena todas las compras de ese tramo', () => {
    const position = expectOpen(stepGrid(openAt(100), candle(1, 100, 100.5, 89, 90), ZERO));
    expect(position.fills).toBe(2);
    expect(position.cash).toBe(-185);
    expect(position.empty).toBe(0);
  });

  it('cada llenado paga comisión maker sobre su valor', () => {
    const position = expectOpen(stepGrid(openAt(100), candle(1, 100, 100.5, 94, 96), FEES));
    expect(position.feesUsdt).toBeCloseTo(0.095, 9);
  });
});

describe('stepGrid: oscilación de varias velas', () => {
  it('suma ciclos, caja y comisiones esperados y se queda con el peor recorrido de cada vela', () => {
    let position = openAt(100);

    // Vela 1: 100 -> 101 -> 94 -> 96. Peor recorrido: O-H-L-C (compra 95 y la deja abierta a 96: +1).
    // El otro (O-L-H-C) compra 95 y la vende en 100: patrimonio 5. Gana el de menor patrimonio.
    position = expectOpen(stepGrid(position, candle(1, 100, 101, 94, 96), FEES));
    expect(position).toMatchObject({ cash: -95, empty: 1, fills: 1, cycles: 0 });
    expect(position.feesUsdt).toBeCloseTo(0.095, 9);

    // Vela 2: sube a 101 y vende en 100: primer ciclo.
    position = expectOpen(stepGrid(position, candle(2, 96, 101, 95.5, 100.5), FEES));
    expect(position).toMatchObject({ cash: 5, empty: 2, fills: 2, cycles: 1 });
    expect(position.feesUsdt).toBeCloseTo(0.195, 9);

    // Vela 3: 100,5 -> 106 -> 99 -> 104. O-H-L-C vende 105 y recompra 100 (patrimonio 9,6);
    // O-L-H-C vende 105 y se queda corto (5,7). Gana el segundo: queda corto 1 SOL, sin segundo ciclo.
    position = expectOpen(stepGrid(position, candle(3, 100.5, 106, 99, 104), FEES));
    expect(position).toMatchObject({ cash: 110, empty: 3, fills: 3, cycles: 1 });
    expect(position.feesUsdt).toBeCloseTo(0.3, 9);

    // Vela 4: baja a 99,5 y recompra en 100: segundo ciclo.
    position = expectOpen(stepGrid(position, candle(4, 104, 104.5, 99.5, 100), FEES));
    expect(position).toMatchObject({ cash: 10, empty: 2, fills: 4, cycles: 2 });
    expect(position.feesUsdt).toBeCloseTo(0.4, 9);

    // Cierre al final de la vela 4: posición 0, sin deslizamiento. 10 - 0,4 de comisiones.
    const closed = closeGridAtClose(position, candle(4, 104, 104.5, 99.5, 100), 'end_of_data', FEES);
    expect(closed).toMatchObject({
      exitReason: 'end_of_data',
      exitPrice: 100,
      filledOrders: 4,
      totalOrders: 4,
      cycles: 2,
      closedAt: 5 * HOUR,
    });
    expect(closed.grossPnlUsdt).toBeCloseTo(10, 9);
    expect(closed.feesUsdt).toBeCloseTo(0.4, 9);
    expect(closed.netPnlUsdt).toBeCloseTo(9.6, 9);
  });

  it('una vela que solo cruza un intervalo (100-105) hace un solo ciclo, aunque lo cruce de ida y vuelta', () => {
    const position = expectOpen(stepGrid(openAt(100), candle(1, 100, 105.5, 99.5, 100), FEES));
    expect(position.cycles).toBe(1);
    expect(position.fills).toBe(2);
    expect(position.cash).toBe(5);
  });

  it('ningún intervalo hace más de un ciclo por vela, con cualquier combinación de high, low y close', () => {
    // Máximos en (105, 110) y mínimos en [95, 100): solo se cruza el intervalo 100-105 (y no el 95-100 ni el 105-110).
    for (const high of [105.5, 107, 109.9, 110]) {
      for (const low of [95, 96, 99.9, 99]) {
        for (const close of [96, 100, 104]) {
          const position = expectOpen(stepGrid(openAt(100), candle(1, 100, high, low, close), FEES));
          expect(position.cycles).toBeLessThanOrEqual(1);
          expect(position.fills).toBeLessThanOrEqual(2);
        }
      }
    }
  });
});

describe('stepGrid: stop bottom y stop top', () => {
  it('stop bottom con todas las compras llenas y sin salto: sale en el stop con deslizamiento', () => {
    const closed = expectClosed(stepGrid(openAt(100), candle(1, 100, 100.5, 84, 86), REAL));
    expect(closed.exitReason).toBe('stop_bottom');
    expect(closed.exitPrice).toBeCloseTo(84.915, 9);
    expect(closed.filledOrders).toBe(2);
    expect(closed.closedAt).toBe(2 * HOUR);
    // Compras 95 y 90 (-185) y venta de 2 SOL a 84,915 (+169,83): -15,17. Comisiones 0,037 + 0,084915.
    expect(closed.grossPnlUsdt).toBeCloseTo(-15.17, 6);
    expect(closed.feesUsdt).toBeCloseTo(0.121915, 6);
    expect(closed.netPnlUsdt).toBeCloseTo(-15.291915, 6);
  });

  it('stop top, espejo: vende 105 y 110 y recompra en el stop con deslizamiento', () => {
    const closed = expectClosed(stepGrid(openAt(100), candle(1, 100, 116, 99.5, 114), REAL));
    expect(closed.exitReason).toBe('stop_top');
    expect(closed.exitPrice).toBeCloseTo(115.115, 9);
    expect(closed.grossPnlUsdt).toBeCloseTo(-15.23, 6);
    expect(closed.netPnlUsdt).toBeCloseTo(-15.388115, 6);
  });

  it('una vela que abre por debajo del stop bottom llena las compras y sale en la apertura con deslizamiento', () => {
    const closed = expectClosed(stepGrid(openAt(100), candle(1, 80, 82, 78, 79), REAL));
    expect(closed.exitReason).toBe('stop_bottom');
    expect(closed.exitPrice).toBeCloseTo(79.92, 9);
    expect(closed.grossPnlUsdt).toBeCloseTo(-25.16, 6);
    expect(closed.netPnlUsdt).toBeCloseTo(-25.27692, 6);
  });

  it('una vela que abre por encima del stop top llena las ventas y sale en la apertura con deslizamiento', () => {
    const closed = expectClosed(stepGrid(openAt(100), candle(1, 120, 122, 118, 119), REAL));
    expect(closed.exitReason).toBe('stop_top');
    expect(closed.exitPrice).toBeCloseTo(120.12, 9);
    expect(closed.netPnlUsdt).toBeCloseTo(-25.40312, 6);
  });

  it('con el plan real, el stop bottom con todas las compras llenas pierde menos que maxLossUsdt', () => {
    const plan = realPlan();
    const costs: Costs = { makerFeeRate: plan.makerFeeRate, takerFeeRate: defaultRiskConfig.takerFeeRate, slippageRate: defaultRiskConfig.slippageRate };
    // Arranca en el techo (152): las 4 compras de abajo, todas llenas, y el stop bottom (144).
    const position = openGrid(plan, candle(0, 152, 152, 152, 152));
    const closed = expectClosed(stepGrid(position, candle(1, 152, 152.5, 143, 144), costs));
    expect(closed.exitReason).toBe('stop_bottom');
    expect(closed.filledOrders).toBe(4);
    expect(closed.exitPrice).toBeCloseTo(143.928, 9);
    // 0,04 x (598 - 4 x 143,928) = -0,89152; comisiones 0,004784 + 0,01151424.
    expect(closed.netPnlUsdt).toBeCloseTo(-0.90781824, 7);
    expect(-closed.netPnlUsdt).toBeLessThanOrEqual(plan.maxLossUsdt);
  });

  it('con el plan real, el stop top con todas las ventas llenas pierde menos que maxLossUsdt', () => {
    const plan = realPlan();
    const costs: Costs = { makerFeeRate: plan.makerFeeRate, takerFeeRate: defaultRiskConfig.takerFeeRate, slippageRate: defaultRiskConfig.slippageRate };
    const position = openGrid(plan, candle(0, 148, 148, 148, 148));
    const closed = expectClosed(stepGrid(position, candle(1, 148, 157, 147.5, 156), costs));
    expect(closed.exitReason).toBe('stop_top');
    expect(closed.filledOrders).toBe(4);
    expect(closed.exitPrice).toBeCloseTo(156.078, 9);
    expect(closed.netPnlUsdt).toBeCloseTo(-0.90978224, 7);
    expect(-closed.netPnlUsdt).toBeLessThanOrEqual(plan.maxLossUsdt);
  });

  it('con un salto en la apertura la pérdida con el plan real supera maxLossUsdt y sale en la apertura', () => {
    const plan = realPlan();
    const costs: Costs = { makerFeeRate: plan.makerFeeRate, takerFeeRate: defaultRiskConfig.takerFeeRate, slippageRate: defaultRiskConfig.slippageRate };
    const bottom = expectClosed(stepGrid(openGrid(plan, candle(0, 152, 152, 152, 152)), candle(1, 142, 143, 141, 142), costs));
    expect(bottom.exitReason).toBe('stop_bottom');
    expect(bottom.exitPrice).toBeCloseTo(141.929, 9);
    expect(bottom.netPnlUsdt).toBeCloseTo(-1.22749832, 7);
    expect(-bottom.netPnlUsdt).toBeGreaterThan(plan.maxLossUsdt);

    const top = expectClosed(stepGrid(openGrid(plan, candle(0, 148, 148, 148, 148)), candle(1, 158, 159, 157, 158), costs));
    expect(top.exitReason).toBe('stop_top');
    expect(top.exitPrice).toBeCloseTo(158.079, 9);
    expect(top.netPnlUsdt).toBeCloseTo(-1.23010232, 7);
    expect(-top.netPnlUsdt).toBeGreaterThan(plan.maxLossUsdt);
  });
});

describe('funding, cierres programados y patrimonio no realizado', () => {
  /** Largo de 1 SOL: compró en 95 (caja -95). */
  function longOne(): GridPosition {
    return expectOpen(stepGrid(openAt(100), candle(1, 100, 101, 94, 96), ZERO));
  }

  /** Corto de 1 SOL: vendió en 105 (caja +105). */
  function shortOne(): GridPosition {
    return expectOpen(stepGrid(openAt(100), candle(1, 100, 105.5, 101, 104), ZERO));
  }

  it('con una posición larga paga funding si la tasa es positiva', () => {
    expect(longOne().empty).toBe(1);
    const position = applyGridFunding(longOne(), { rate: 0.0001, markPrice: 96 });
    expect(position.fundingUsdt).toBeCloseTo(-0.0096, 9);
  });

  it('con una posición corta cobra funding si la tasa es positiva', () => {
    expect(shortOne().empty).toBe(3);
    const position = applyGridFunding(shortOne(), { rate: 0.0001, markPrice: 104 });
    expect(position.fundingUsdt).toBeCloseTo(0.0104, 9);
  });

  it('con tasa negativa el largo cobra', () => {
    const position = applyGridFunding(longOne(), { rate: -0.0001, markPrice: 96 });
    expect(position.fundingUsdt).toBeCloseTo(0.0096, 9);
  });

  it('con la posición en 0 el funding es 0 (no -0) y no cambia', () => {
    const position = applyGridFunding(openAt(100), { rate: 0.0001, markPrice: 100 });
    expect(position.fundingUsdt).toBe(0);
  });

  it('el funding se acumula y entra en el resultado del cierre', () => {
    const funded = applyGridFunding(applyGridFunding(longOne(), { rate: 0.0001, markPrice: 96 }), { rate: 0.0001, markPrice: 100 });
    expect(funded.fundingUsdt).toBeCloseTo(-0.0096 - 0.01, 9);
    const closed = closeGridAtOpen(funded, candle(2, 98, 99, 97, 98), 'adx_trend', ZERO);
    expect(closed.fundingUsdt).toBeCloseTo(-0.0196, 9);
    // 98 - 95 = 3, menos el funding.
    expect(closed.netPnlUsdt).toBeCloseTo(3 - 0.0196, 9);
  });

  it('closeGridAtOpen cierra en la apertura con deslizamiento y closedAt = openTime de la vela', () => {
    const closed = closeGridAtOpen(longOne(), candle(5, 98, 99, 97, 98), 'out_of_range', REAL);
    expect(closed.exitReason).toBe('out_of_range');
    expect(closed.exitPrice).toBeCloseTo(97.902, 9);
    expect(closed.closedAt).toBe(5 * HOUR);
    // -95 + 97,902 = 2,902; comisiones maker 0,0002 x 95 (la posición se armó con costos cero: 0) + taker 0,0005 x 97,902.
    expect(closed.grossPnlUsdt).toBeCloseTo(2.902, 9);
    expect(closed.netPnlUsdt).toBeCloseTo(2.902 - 0.048951, 9);
  });

  it('closeGridAtClose cierra al cierre de la vela y closedAt = closeTime + 1', () => {
    const closed = closeGridAtClose(shortOne(), candle(5, 98, 99, 97, 98), 'end_of_data', REAL);
    // Corto: la recompra paga el deslizamiento: 98 x 1,001 = 98,098.
    expect(closed.exitPrice).toBeCloseTo(98.098, 9);
    expect(closed.closedAt).toBe(6 * HOUR);
    expect(closed.grossPnlUsdt).toBeCloseTo(105 - 98.098, 9);
  });

  it('cerrar con la posición en 0 no paga deslizamiento ni comisión y da resultado 0', () => {
    const closed = closeGridAtOpen(openAt(100), candle(3, 100, 101, 99, 100), 'out_of_range', REAL);
    expect(closed.exitPrice).toBe(100);
    expect(closed.netPnlUsdt).toBe(0);
    expect(closed.feesUsdt).toBe(0);
  });

  it('markGridToMarket valúa la posición, resta comisiones y suma funding', () => {
    expect(markGridToMarket(longOne(), 96)).toBeCloseTo(1, 9);
    expect(markGridToMarket(longOne(), 90)).toBeCloseTo(-5, 9);
    expect(markGridToMarket(shortOne(), 104)).toBeCloseTo(1, 9);
    const withFees = expectOpen(stepGrid(openAt(100), candle(1, 100, 101, 94, 96), FEES));
    expect(markGridToMarket(withFees, 96)).toBeCloseTo(1 - 0.095, 9);
    const funded = applyGridFunding(withFees, { rate: 0.0001, markPrice: 96 });
    expect(markGridToMarket(funded, 96)).toBeCloseTo(1 - 0.095 - 0.0096, 9);
    expect(markGridToMarket(openAt(100), 123)).toBe(0);
  });
});

describe('inmutabilidad', () => {
  it('stepGrid no modifica la posición que recibe, ni cuando llena ni cuando cierra', () => {
    const position = deepFreeze(openAt(100));
    const snapshot = structuredClone(position);
    stepGrid(position, candle(1, 100, 101, 94, 96), FEES);
    stepGrid(position, candle(1, 100, 106, 99, 104), FEES);
    stepGrid(position, candle(1, 100, 100.5, 84, 86), REAL);
    stepGrid(position, candle(1, 80, 82, 78, 79), REAL);
    expect(position).toEqual(snapshot);
  });

  it('applyGridFunding no modifica la posición que recibe', () => {
    const position = deepFreeze(openAt(100));
    const snapshot = structuredClone(position);
    applyGridFunding(position, { rate: 0.0001, markPrice: 100 });
    expect(position).toEqual(snapshot);
  });
});
