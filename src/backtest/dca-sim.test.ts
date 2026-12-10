// Prueba el simulador de Futures DCA del backtest (TB-16, parte 5) con velas armadas a mano: base con deslizamiento,
// llenado de las DCA solo si el precio las atraviesa, stop contra TP, salto en la apertura, TP recalculado con el
// promedio, liquidación, espejo en corto, funding, cierres programados, patrimonio no realizado e inmutabilidad.
import { describe, expect, it } from 'vitest';
import { fourHourSeries, hourlySeries, mirror, solFilters } from '../../tests/fixtures/dca/candles.js';
import { buildDcaPlan, dcaLevels, type DcaPlan } from '../strategies/dca/index.js';
import {
  applyDcaFunding,
  closeDcaAtClose,
  closeDcaAtOpen,
  markDcaToMarket,
  openDca,
  stepDca,
} from './dca-sim.js';
import type { ClosedPosition, Costs, DcaPosition, SimCandle, StepResult } from './types.js';

const HOUR = 3_600_000;
const MMR = 0.01;

/** Comisiones reales, sin deslizamiento: los números salen redondos. */
const NO_SLIP: Costs = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0 };
/** Las mismas comisiones con 0,1% de deslizamiento. */
const SLIP: Costs = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.001 };

/** Vela de 1h número `hour` (desde 0), con su `closeTime` = apertura + 1h − 1 ms. */
function candle(hour: number, open: number, high: number, low: number, close: number): SimCandle {
  return { openTime: hour * HOUR, closeTime: hour * HOUR + HOUR - 1, open, high, low, close };
}

function realPlan(side: 'long' | 'short', capital = 200): DcaPlan {
  const long = side === 'long';
  const result = buildDcaPlan({
    regime: long ? 'tendencia_alcista' : 'tendencia_bajista',
    dailyTrend: long ? 'alcista' : 'bajista',
    candles1h: long ? hourlySeries({ pullbackBars: 6 }) : mirror(hourlySeries({ pullbackBars: 6 })),
    candles4h: long ? fourHourSeries() : mirror(fourHourSeries()),
    capital,
    filters: solFilters,
  });
  if (result.status !== 'plan') throw new Error(`se esperaba un plan y salió ${result.status}`);
  return result.plan;
}

/**
 * Plan armado a mano con la forma de uno real: base + 2 DCA, cada orden con `margin` y el `leverage` dado,
 * desviación 1%, stop 5% y TP 2%. Con margen × apalancamiento = 100 USDT por orden.
 */
function handPlan(side: 'long' | 'short', leverage: number, margin: number): DcaPlan {
  const base = realPlan(side);
  return {
    ...base,
    side,
    leverage,
    maxLossUsdt: 10,
    orders: base.orders.slice(0, 3).map((order) => ({ ...order, margin })),
    binance: {
      ...base.binance,
      priceDeviation: 0.01,
      stopLossPct: 0.05,
      takeProfitTarget: 0.02,
      maxDcaOrders: 2,
      leverage,
    },
  };
}

/** Largo abierto a 100: base 1,00; DCA 99 (1,01) y 98 (1,02); stop 95; TP 102. */
function openLong(costs: Costs = NO_SLIP, leverage = 2): DcaPosition {
  return openDca(handPlan('long', leverage, 100 / leverage / 1), candle(0, 100, 100, 100, 100), costs, solFilters, MMR);
}

/** Corto abierto a 100: base 1,00; DCA 101 (0,99) y 102 (0,98); stop 105; TP 98. */
function openShort(costs: Costs = NO_SLIP, leverage = 2): DcaPosition {
  return openDca(handPlan('short', leverage, 100 / leverage / 1), candle(0, 100, 100, 100, 100), costs, solFilters, MMR);
}

function expectOpen(result: StepResult<DcaPosition>): DcaPosition {
  if (!('position' in result)) throw new Error(`se esperaba una posición abierta y salió ${JSON.stringify(result)}`);
  return result.position;
}

function expectClosed(result: StepResult<DcaPosition>): ClosedPosition {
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

describe('openDca: la base entra a mercado en la apertura', () => {
  it('largo: paga el deslizamiento, trunca la cantidad al step y arma las DCA y el stop desde ese precio', () => {
    const position = openDca(handPlan('long', 2, 50), candle(0, 100, 101, 99, 100), SLIP, solFilters, MMR);
    // Base: 100 x 1,001 = 100,1. Cantidad: 100 / 100,1 = 0,999 -> 0,99. Comisión taker: 100,1 x 0,99 x 0,0005.
    expect(position.averagePrice).toBeCloseTo(100.1, 9);
    expect(position.quantity).toBe(0.99);
    expect(position.costBasis).toBeCloseTo(99.099, 9);
    expect(position.feesUsdt).toBeCloseTo(0.0495495, 9);
    // DCA: 100,1 x 0,99 = 99,099 -> 99,10 y 100,1 x 0,98 = 98,098 -> 98,10 (tick hacia arriba). Stop 95,095 -> 95,09.
    expect(position.pending.map((order) => order.price)).toEqual([99.1, 98.1]);
    expect(position.pending.map((order) => order.quantity)).toEqual([1, 1.01]);
    expect(position.stopPrice).toBe(95.09);
    // TP: 100,1 x 1,02 = 102,102 -> 102,10.
    expect(position.takeProfitPrice).toBe(102.1);
    expect(position).toMatchObject({
      strategy: 'dca',
      symbol: 'SOLUSDT',
      side: 'long',
      leverage: 2,
      openedAt: 0,
      filledOrders: 1,
      totalOrders: 3,
      fundingUsdt: 0,
      riskUsdt: 10,
    });
  });

  it('corto: el deslizamiento lo vende más barato y los niveles espejan', () => {
    const position = openDca(handPlan('short', 2, 50), candle(0, 100, 101, 99, 100), SLIP, solFilters, MMR);
    // Base: 100 x 0,999 = 99,9; cantidad 100 / 99,9 = 1,001 -> 1,00. DCA 99,9 x 1,01 = 100,899 -> 100,89; x 1,02 = 101,898 -> 101,89.
    expect(position.averagePrice).toBeCloseTo(99.9, 9);
    expect(position.quantity).toBe(1);
    expect(position.pending.map((order) => order.price)).toEqual([100.89, 101.89]);
    // Stop 99,9 x 1,05 = 104,895 -> 104,90 (hacia arriba). TP 99,9 x 0,98 = 97,902 -> 97,90.
    expect(position.stopPrice).toBe(104.9);
    expect(position.takeProfitPrice).toBe(97.9);
  });

  it('con un plan real, las DCA y el stop coinciden con dcaLevels desde el precio real de la base', () => {
    for (const side of ['long', 'short'] as const) {
      const plan = realPlan(side);
      const position = openDca(plan, candle(0, 150, 151, 149, 150), SLIP, solFilters, MMR);
      const basePrice = side === 'long' ? 150 * 1.001 : 150 * 0.999;
      const levels = dcaLevels(side, basePrice, plan.binance, solFilters);
      expect(position.pending.map((order) => order.price)).toEqual(levels.dcaPrices);
      expect(position.stopPrice).toBe(levels.stopPrice);
      expect(position.pending).toHaveLength(plan.dcaOrderCount);
      expect(position.totalOrders).toBe(plan.dcaOrderCount + 1);
    }
  });

  it('rechaza con RangeError una base que queda en cantidad 0 al truncar al step', () => {
    // Margen 0,10 x 2 = 0,20 USDT a 100 = 0,002 -> 0 con step 0,01.
    expect(() => openDca(handPlan('long', 2, 0.1), candle(0, 100, 100, 100, 100), NO_SLIP, solFilters, MMR)).toThrow(RangeError);
  });
});

describe('stepDca: llenado de las DCA', () => {
  it('una vela cuyo low iguala el precio de la DCA no la llena', () => {
    const result = expectOpen(stepDca(openLong(), candle(1, 100, 100.5, 99, 100), NO_SLIP));
    expect(result.pending).toHaveLength(2);
    expect(result.quantity).toBe(1);
    expect(result.filledOrders).toBe(1);
  });

  it('con low por debajo del precio llena solo esa DCA, con comisión maker, y recalcula promedio y TP', () => {
    const result = expectOpen(stepDca(openLong(), candle(1, 100, 100.5, 98.99, 99.5), NO_SLIP));
    expect(result.filledOrders).toBe(2);
    expect(result.pending.map((order) => order.price)).toEqual([98]);
    expect(result.quantity).toBeCloseTo(2.01, 9);
    expect(result.costBasis).toBeCloseTo(199.99, 9);
    expect(result.averagePrice).toBeCloseTo(99.4975124, 6);
    // TP: 99,4975124 x 1,02 = 101,48746 -> 101,49.
    expect(result.takeProfitPrice).toBe(101.49);
    // Base taker 100 x 1 x 0,0005 = 0,05; DCA maker 99 x 1,01 x 0,0002 = 0,019998.
    expect(result.feesUsdt).toBeCloseTo(0.069998, 9);
  });

  it('una vela que atraviesa dos DCA las llena a las dos', () => {
    const result = expectOpen(stepDca(openLong(), candle(1, 100, 100.5, 97.5, 98), NO_SLIP));
    expect(result.filledOrders).toBe(3);
    expect(result.pending).toHaveLength(0);
    expect(result.quantity).toBeCloseTo(3.03, 9);
  });

  it('corto: high igual al precio no llena y high por encima sí', () => {
    const equal = expectOpen(stepDca(openShort(), candle(1, 100, 101, 99.5, 100), NO_SLIP));
    expect(equal.pending).toHaveLength(2);
    const above = expectOpen(stepDca(openShort(), candle(1, 100, 101.01, 99.5, 100), NO_SLIP));
    expect(above.pending.map((order) => order.price)).toEqual([102]);
    expect(above.quantity).toBeCloseTo(1.99, 9);
  });
});

describe('stepDca: stop y take profit', () => {
  it('con el stop y el TP en la misma vela gana el stop, y antes llena las DCA pendientes', () => {
    const closed = expectClosed(stepDca(openLong(), candle(1, 100, 103, 94, 96), NO_SLIP));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBe(95);
    expect(closed.filledOrders).toBe(3);
    // 3,03 SOL con costo 299,95: 95 x 3,03 - 299,95 = -12,10. Comisiones: 0,05 + 0,03999 + 0,143925 = 0,233915.
    expect(closed.grossPnlUsdt).toBeCloseTo(-12.1, 6);
    expect(closed.feesUsdt).toBeCloseTo(0.233915, 6);
    expect(closed.netPnlUsdt).toBeCloseTo(-12.333915, 6);
    expect(closed.closedAt).toBe(2 * HOUR);
    expect(closed.openedAt).toBe(0);
  });

  it('el stop se activa con solo tocarlo (low igual al stop) y sale con deslizamiento en contra', () => {
    const closed = expectClosed(stepDca(openLong(), candle(1, 100, 100.5, 95, 97), SLIP));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(94.905, 9);
  });

  it('una vela que abre del otro lado del stop sale en la apertura con deslizamiento y llena antes las DCA', () => {
    const closed = expectClosed(stepDca(openLong(), candle(1, 94, 96, 93, 95), SLIP));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(93.906, 9);
    expect(closed.filledOrders).toBe(3);
    // 93,906 x 3,03 - 299,95 = -15,41482; comisiones 0,05 + 0,03999 + 0,14226759 = 0,23225759.
    expect(closed.grossPnlUsdt).toBeCloseTo(-15.41482, 5);
    expect(closed.netPnlUsdt).toBeCloseTo(-15.64707759, 5);
    expect(closed.closedAt).toBe(2 * HOUR);
  });

  it('el TP no se evalúa en la vela de apertura (se llenó la base) y se cumple en la siguiente', () => {
    const position = expectOpen(stepDca(openLong(), candle(0, 100, 103, 99.5, 102), NO_SLIP));
    expect(position.filledOrders).toBe(1);
    const closed = expectClosed(stepDca(position, candle(1, 102, 103, 101, 102), NO_SLIP));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBe(102);
  });

  it('el TP no se evalúa en una vela donde se llenó una DCA, aunque el high lo supere', () => {
    const position = expectOpen(stepDca(openLong(), candle(1, 100, 103, 98.99, 102), NO_SLIP));
    expect(position.filledOrders).toBe(2);
  });

  it('el TP se recalcula con el promedio: sale en 101,49 aunque el TP original era 102', () => {
    const afterFill = expectOpen(stepDca(openLong(), candle(1, 100, 100.5, 98.99, 99.5), NO_SLIP));
    expect(afterFill.takeProfitPrice).toBe(101.49);
    // high igual al TP: no sale.
    const touching = expectOpen(stepDca(afterFill, candle(2, 99.5, 101.49, 99.5, 101), NO_SLIP));
    expect(touching.filledOrders).toBe(2);
    // high 101,5 > 101,49 pero < 102: solo sale porque el TP se recalculó.
    const closed = expectClosed(stepDca(afterFill, candle(3, 99.5, 101.5, 99.5, 101), NO_SLIP));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBe(101.49);
    expect(closed.closedAt).toBe(4 * HOUR);
    // 101,49 x 2,01 - 199,99 = 4,0049; comisiones 0,05 + 0,019998 + 0,10199 = 0,17199.
    expect(closed.grossPnlUsdt).toBeCloseTo(4.0049, 6);
    expect(closed.feesUsdt).toBeCloseTo(0.17199545, 6);
    expect(closed.netPnlUsdt).toBeCloseTo(3.83290455, 6);
    expect(closed.cycles).toBe(0);
  });
});

describe('stepDca: liquidación', () => {
  it('un salto más allá de la liquidación corta la pérdida en el margen puesto', () => {
    // Apalancamiento 5x, margen 20 por orden. Promedio con todo lleno 98,99: liquidación 98,99 x 0,8 / 0,99 = 79,99.
    const closed = expectClosed(stepDca(openLong(NO_SLIP, 5), candle(1, 70, 72, 68, 70), SLIP));
    expect(closed.exitReason).toBe('liquidation');
    // Bruto = -margen = -299.95 / 5. Comisiones a mano: entradas 0,05 + 0,019998 + 0,019992 = 0,08999;
    // salida 69,93 (70 con 0,1% de deslizamiento) x 3,03 x 0,0005 = 0,10594395. Neto = bruto - comisiones.
    expect(closed.grossPnlUsdt).toBeCloseTo(-59.99, 6);
    expect(closed.feesUsdt).toBeCloseTo(0.19593395, 6);
    expect(closed.netPnlUsdt).toBeCloseTo(-60.18593395, 6);
  });

  it('liquidación con funding: bruto = -margen y neto = bruto - comisiones + funding', () => {
    // Largo 5x, promedio 100, cantidad 1, costo 100, margen 20; comisiones previas 0,05; funding -0,3; stop 85.
    const position: DcaPosition = { ...openLong(NO_SLIP, 5), pending: [], feesUsdt: 0.05, fundingUsdt: -0.3, stopPrice: 85 };
    const closed = expectClosed(stepDca(position, candle(1, 70, 71, 69, 70), NO_SLIP));
    expect(closed.exitReason).toBe('liquidation');
    // Comisión de salida: 70 x 1 x 0,0005 = 0,035; comisiones totales 0,085.
    expect(closed.grossPnlUsdt).toBeCloseTo(-20, 9);
    expect(closed.feesUsdt).toBeCloseTo(0.085, 9);
    expect(closed.netPnlUsdt).toBeCloseTo(-20 - 0.085 - 0.3, 9);
  });

  it('con 5x y la salida en el stop (95, sobre la liquidación 79,99) no hay liquidación', () => {
    const closed = expectClosed(stepDca(openLong(NO_SLIP, 5), candle(1, 100, 101, 94, 96), NO_SLIP));
    expect(closed.exitReason).toBe('stop');
  });

  it('si el llenado del stop queda más allá de la liquidación (20x) la pérdida es el margen, no más', () => {
    // 20x, margen 5 por orden: liquidación 98,99 x 0,95 / 0,99 = 94,99; el stop llena a 94,905.
    const closed = expectClosed(stepDca(openLong(NO_SLIP, 20), candle(1, 100, 101, 94, 96), SLIP));
    expect(closed.exitReason).toBe('liquidation');
    // Bruto = -299.95 / 20 = -14,9975. Comisiones: entradas 0,08999 + salida 94,905 x 3,03 x 0,0005 = 0,14378 (0,233771).
    expect(closed.grossPnlUsdt).toBeCloseTo(-14.9975, 6);
    expect(closed.netPnlUsdt).toBeCloseTo(-15.231271, 5);
  });

  it('corto: un salto por encima de la liquidación también corta en el margen', () => {
    // Liquidación del corto con todo lleno (promedio 299,95 / 2,97 = 100,99 con 5x): 100,99 x 1,2 / 1,01 = 119,99; abre en 130.
    const closed = expectClosed(stepDca(openShort(NO_SLIP, 5), candle(1, 130, 132, 129, 131), SLIP));
    expect(closed.exitReason).toBe('liquidation');
    // Bruto = -59,99. Comisiones: entradas 0,08999 + salida 130,13 x 2,97 x 0,0005 = 0,19324305.
    expect(closed.grossPnlUsdt).toBeCloseTo(-59.99, 6);
    expect(closed.netPnlUsdt).toBeCloseTo(-60.273233, 5);
  });

  it('con un plan real (apalancamiento bajo) la liquidación queda más allá del stop: un cierre al stop con todo lleno es "stop"', () => {
    for (const side of ['long', 'short'] as const) {
      const plan = realPlan(side);
      const position = openDca(plan, candle(0, 150, 150, 150, 150), NO_SLIP, solFilters, MMR);
      const crash = side === 'long' ? candle(1, 150, 150.5, 100, 110) : candle(1, 150, 200, 149.5, 190);
      const closed = expectClosed(stepDca(position, crash, SLIP));
      expect(closed.exitReason).toBe('stop');
      expect(closed.filledOrders).toBe(plan.dcaOrderCount + 1);
      expect(closed.netPnlUsdt).toBeLessThan(0);
      // Una pérdida de stop real es menor que el margen total puesto.
      expect(-closed.netPnlUsdt).toBeLessThan(plan.totalMargin);
    }
  });
});

describe('stepDca: corto, espejo del largo', () => {
  it('con stop y TP en la misma vela gana el stop y llena antes las DCA', () => {
    const closed = expectClosed(stepDca(openShort(), candle(1, 100, 106, 97, 100), NO_SLIP));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBe(105);
    expect(closed.filledOrders).toBe(3);
    // 1 + 0,99 + 0,98 = 2,97 con costo 299,95: -(105 x 2,97 - 299,95) = -11,90; comisiones 0,05 + 0,03999 + 0,155925.
    expect(closed.grossPnlUsdt).toBeCloseTo(-11.9, 6);
    expect(closed.netPnlUsdt).toBeCloseTo(-12.145915, 6);
  });

  it('una vela que abre por encima del stop sale en la apertura pagando el deslizamiento', () => {
    const closed = expectClosed(stepDca(openShort(), candle(1, 106, 107, 105, 106), SLIP));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(106.106, 9);
    expect(closed.netPnlUsdt).toBeCloseTo(-15.43237741, 5);
  });

  it('el TP del corto sale con low por debajo del TP y no con low igual', () => {
    const touching = expectOpen(stepDca(openShort(), candle(1, 100, 100.5, 98, 99), NO_SLIP));
    expect(touching.filledOrders).toBe(1);
    const closed = expectClosed(stepDca(openShort(), candle(2, 100, 100.5, 97.99, 99), NO_SLIP));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBe(98);
    // Ganancia: -(98 x 1 - 100) = 2; comisiones 0,05 + 98 x 0,0005 = 0,099.
    expect(closed.netPnlUsdt).toBeCloseTo(1.901, 6);
  });
});

describe('funding, cierres programados y patrimonio no realizado', () => {
  it('el largo paga funding con tasa positiva y el corto cobra', () => {
    const long = applyDcaFunding(openLong(), { rate: 0.0001, markPrice: 100 });
    expect(long.fundingUsdt).toBeCloseTo(-0.01, 9);
    const short = applyDcaFunding(openShort(), { rate: 0.0001, markPrice: 100 });
    expect(short.fundingUsdt).toBeCloseTo(0.01, 9);
  });

  it('el funding se acumula y usa la cantidad que hay en ese momento', () => {
    const once = applyDcaFunding(openLong(), { rate: 0.0001, markPrice: 100 });
    const filled = expectOpen(stepDca(once, candle(1, 100, 100.5, 98.99, 99.5), NO_SLIP));
    const twice = applyDcaFunding(filled, { rate: -0.0002, markPrice: 99 });
    // Segundo cobro con 2,01 SOL largos a 99 y tasa negativa: +2,01 x 99 x 0,0002 = +0,039798.
    expect(twice.fundingUsdt).toBeCloseTo(-0.01 + 0.039798, 9);
  });

  it('el funding acumulado entra en el resultado del cierre', () => {
    const position = applyDcaFunding(openLong(), { rate: 0.0001, markPrice: 100 });
    const closed = closeDcaAtOpen(position, candle(1, 101, 102, 100, 101), 'close_signal', NO_SLIP);
    expect(closed.fundingUsdt).toBeCloseTo(-0.01, 9);
    // Bruto 101 - 100 = 1; comisiones 0,05 + 101 x 0,0005 = 0,1005; funding -0,01.
    expect(closed.netPnlUsdt).toBeCloseTo(1 - 0.1005 - 0.01, 9);
  });

  it('closeDcaAtOpen cierra en la apertura con deslizamiento y closedAt = openTime de la vela', () => {
    const closed = closeDcaAtOpen(openLong(), candle(5, 101, 102, 100, 101), 'close_signal', SLIP);
    expect(closed.exitReason).toBe('close_signal');
    expect(closed.exitPrice).toBeCloseTo(100.899, 9);
    expect(closed.closedAt).toBe(5 * HOUR);
  });

  it('closeDcaAtClose cierra al cierre de la vela y closedAt = closeTime + 1', () => {
    const closed = closeDcaAtClose(openLong(), candle(5, 101, 102, 100, 101.5), 'end_of_data', SLIP);
    expect(closed.exitReason).toBe('end_of_data');
    expect(closed.exitPrice).toBeCloseTo(101.3985, 9);
    expect(closed.closedAt).toBe(6 * HOUR);
  });

  it('un cierre programado más allá de la liquidación también corta en el margen', () => {
    const closed = closeDcaAtOpen(openLong(NO_SLIP, 20), candle(5, 90, 91, 89, 90), 'close_signal', NO_SLIP);
    expect(closed.exitReason).toBe('liquidation');
    // Bruto = -100 / 20 = -5; comisiones 0,05 de entrada + 90 x 1 x 0,0005 = 0,045 de salida.
    expect(closed.grossPnlUsdt).toBeCloseTo(-5, 9);
    expect(closed.netPnlUsdt).toBeCloseTo(-5.095, 9);
  });

  it('markDcaToMarket resta las comisiones ya pagadas y suma el funding', () => {
    const position = openLong();
    // Un largo de 1 SOL a 100 valuado a 101: +1, menos la comisión de la base (0,05).
    expect(markDcaToMarket(position, 101)).toBeCloseTo(0.95, 9);
    expect(markDcaToMarket(position, 98)).toBeCloseTo(-2.05, 9);
    const withFunding = applyDcaFunding(position, { rate: 0.0001, markPrice: 100 });
    expect(markDcaToMarket(withFunding, 101)).toBeCloseTo(0.94, 9);
    // Corto de 1 SOL a 100 valuado a 99: +1 - 0,05; con funding cobrado +0,01.
    expect(markDcaToMarket(openShort(), 99)).toBeCloseTo(0.95, 9);
    expect(markDcaToMarket(applyDcaFunding(openShort(), { rate: 0.0001, markPrice: 100 }), 99)).toBeCloseTo(0.96, 9);
  });
});

describe('inmutabilidad', () => {
  it('stepDca no modifica la posición que recibe, ni cuando llena ni cuando cierra', () => {
    const position = deepFreeze(openLong());
    const snapshot = structuredClone(position);
    stepDca(position, candle(1, 100, 100.5, 97.5, 98), NO_SLIP);
    stepDca(position, candle(1, 100, 103, 94, 96), NO_SLIP);
    stepDca(position, candle(1, 94, 96, 93, 95), SLIP);
    expect(position).toEqual(snapshot);
  });

  it('applyDcaFunding no modifica la posición que recibe', () => {
    const position = deepFreeze(openShort());
    const snapshot = structuredClone(position);
    applyDcaFunding(position, { rate: 0.0001, markPrice: 100 });
    expect(position).toEqual(snapshot);
  });
});
