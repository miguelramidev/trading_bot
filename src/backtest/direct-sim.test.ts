// Prueba el simulador de operación directa del backtest (TB-31) con velas armadas a mano: TP, stop, ambos en la misma
// vela, salto del stop, entrada límite, long y short, funding, rechazo de risk/, cierres forzados e inmutabilidad.
import { describe, expect, it } from 'vitest';
import { defaultRiskConfig } from '../config/risk.js';
import type { SymbolFilters } from '../exchange/types.js';
import {
  applyDirectFunding,
  closeDirectAtClose,
  closeDirectAtOpen,
  markDirectToMarket,
  openDirect,
  stepDirect,
  stepDirectPending,
} from './direct-sim.js';
import type { Costs, DirectPendingOrder, DirectPosition, DirectSignal, SimCandle } from './types.js';

const HOUR = 3_600_000;
const NO_SLIP: Costs = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0 };
const SLIP: Costs = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.001 };
const FILTERS: SymbolFilters = { symbol: 'SOLUSDT', tickSize: 0.01, tickDecimals: 2, stepSize: 0.001, stepDecimals: 3, minQty: 0.001, minNotional: 5 };
/** Con 50 USDT y 2% de riesgo: 1 USDT a perder al stop. */
const CAPITAL = 50;

function candle(hour: number, open: number, high: number, low: number, close: number): SimCandle {
  return { openTime: hour * HOUR, closeTime: hour * HOUR + HOUR - 1, open, high, low, close };
}

const LONG: DirectSignal = { symbol: 'SOLUSDT', side: 'long', entry: { type: 'market' }, stopPrice: 98, takeProfitPrice: 104 };
const SHORT: DirectSignal = { symbol: 'SOLUSDT', side: 'short', entry: { type: 'market' }, stopPrice: 102, takeProfitPrice: 96 };

function openMarket(signal: DirectSignal, costs: Costs = NO_SLIP, hour = 0): DirectPosition {
  const result = openDirect(signal, CAPITAL, candle(hour, 100, 100.5, 99.5, 100), costs, FILTERS, defaultRiskConfig);
  if (result.status !== 'open') throw new Error(`se esperaba una posición abierta y salió ${result.status}`);
  return result.position;
}

function closedOf(result: ReturnType<typeof stepDirect>) {
  if (!('closed' in result)) throw new Error('se esperaba un cierre');
  return result.closed;
}

describe('openDirect', () => {
  it('abre a mercado en la apertura con deslizamiento en contra y cantidad de risk/', () => {
    const long = openMarket(LONG, SLIP);
    expect(long.entryPrice).toBeCloseTo(100.1, 8);
    expect(long.quantity).toBeGreaterThan(0);
    expect(long.quantity / FILTERS.stepSize).toBeCloseTo(Math.round(long.quantity / FILTERS.stepSize), 6);
    expect(long.feesUsdt).toBeCloseTo(long.entryPrice * long.quantity * SLIP.takerFeeRate, 10);
    expect(long.riskUsdt).toBeLessThanOrEqual(CAPITAL * defaultRiskConfig.riskPerTrade);
    expect(long.openedAt).toBe(0);
    expect(openMarket(SHORT, SLIP).entryPrice).toBeCloseTo(99.9, 8);
  });

  it('rechaza cuando risk/ rechaza (stop muy cerca: hace falta más apalancamiento del permitido)', () => {
    const tight = { ...LONG, stopPrice: 99.9 };
    const result = openDirect(tight, CAPITAL, candle(0, 100, 101, 99, 100), NO_SLIP, FILTERS, defaultRiskConfig);
    expect(result).toMatchObject({ status: 'rejected', code: 'max_leverage' });
  });

  it('rechaza un stop del lado equivocado y un take profit del lado equivocado', () => {
    const c = candle(0, 100, 101, 99, 100);
    expect(openDirect({ ...LONG, stopPrice: 101 }, CAPITAL, c, NO_SLIP, FILTERS, defaultRiskConfig)).toMatchObject({ code: 'invalid_stop' });
    expect(openDirect({ ...LONG, takeProfitPrice: 99 }, CAPITAL, c, NO_SLIP, FILTERS, defaultRiskConfig)).toMatchObject({ code: 'invalid_take_profit' });
    expect(openDirect({ ...SHORT, takeProfitPrice: 101 }, CAPITAL, c, NO_SLIP, FILTERS, defaultRiskConfig)).toMatchObject({ code: 'invalid_take_profit' });
  });

  it('rechaza por mínimo de cantidad cuando el capital es muy chico', () => {
    const result = openDirect(LONG, 0.1, candle(0, 100, 101, 99, 100), NO_SLIP, FILTERS, defaultRiskConfig);
    expect(result.status).toBe('rejected');
  });

  it('con límite deja la orden pendiente calculada al precio de la límite y no abre nada', () => {
    const limit: DirectSignal = { ...LONG, entry: { type: 'limit', price: 99 } };
    const result = openDirect(limit, CAPITAL, candle(0, 100, 101, 99.5, 100), SLIP, FILTERS, defaultRiskConfig);
    expect(result.status).toBe('pending');
  });
});

describe('stepDirect: salidas', () => {
  it('largo: el TP se llena si el precio lo atraviesa, con comisión maker y sin deslizamiento', () => {
    const position = openMarket(LONG, SLIP);
    const closed = closedOf(stepDirect(position, candle(1, 101, 105, 100.5, 104), SLIP));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBe(104);
    expect(closed.closedAt).toBe(2 * HOUR);
    expect(closed.grossPnlUsdt).toBeCloseTo((104 - position.entryPrice) * position.quantity, 10);
    expect(closed.feesUsdt).toBeCloseTo(position.feesUsdt + 104 * position.quantity * SLIP.makerFeeRate, 10);
    expect(closed.netPnlUsdt).toBeCloseTo(closed.grossPnlUsdt - closed.feesUsdt, 10);
    expect(closed.rMultiple).toBeCloseTo(closed.netPnlUsdt / position.riskUsdt, 10);
    expect(closed.rMultiple).toBeGreaterThan(1);
  });

  it('el TP exactamente tocado (sin atravesar) no se llena', () => {
    const position = openMarket(LONG);
    const result = stepDirect(position, candle(1, 101, 104, 100.5, 103), NO_SLIP);
    expect('position' in result).toBe(true);
  });

  it('largo: el stop sale a mercado con deslizamiento y comisión taker; pierde cerca de 1R', () => {
    const position = openMarket(LONG, SLIP);
    const closed = closedOf(stepDirect(position, candle(1, 100, 100.5, 97.5, 98), SLIP));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(98 * 0.999, 8);
    expect(closed.feesUsdt).toBeCloseTo(position.feesUsdt + closed.exitPrice * position.quantity * SLIP.takerFeeRate, 10);
    expect(closed.netPnlUsdt).toBeLessThan(0);
    expect(closed.rMultiple).toBeLessThan(-1);
    expect(closed.rMultiple).toBeGreaterThan(-1.2);
  });

  it('si el stop y el TP se tocan en la misma vela, gana el stop', () => {
    const position = openMarket(LONG);
    const closed = closedOf(stepDirect(position, candle(1, 100, 106, 97, 103), NO_SLIP));
    expect(closed.exitReason).toBe('stop');
    expect(closed.netPnlUsdt).toBeLessThan(0);
  });

  it('gap a través del stop: sale en la apertura con deslizamiento, peor que el stop', () => {
    const position = openMarket(LONG, SLIP);
    const closed = closedOf(stepDirect(position, candle(1, 95, 96, 94, 95), SLIP));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(95 * 0.999, 8);
    expect(closed.rMultiple).toBeLessThan(-2);
  });

  it('gap a favor del TP: el TP se llena al precio del TP (límite, sin mejora de precio)', () => {
    const position = openMarket(LONG);
    const closed = closedOf(stepDirect(position, candle(1, 110, 111, 109, 110), NO_SLIP));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBe(104);
  });

  it('corto: espejo con TP, stop y gap', () => {
    const position = openMarket(SHORT, SLIP);
    const tp = closedOf(stepDirect(position, candle(1, 99, 99.5, 95, 96), SLIP));
    expect(tp.exitReason).toBe('take_profit');
    expect(tp.grossPnlUsdt).toBeCloseTo((position.entryPrice - 96) * position.quantity, 10);
    expect(tp.netPnlUsdt).toBeGreaterThan(0);

    const stop = closedOf(stepDirect(position, candle(1, 100, 102.5, 99.5, 102), SLIP));
    expect(stop.exitPrice).toBeCloseTo(102 * 1.001, 8);
    expect(stop.netPnlUsdt).toBeLessThan(0);

    const both = closedOf(stepDirect(position, candle(1, 100, 103, 95, 99), SLIP));
    expect(both.exitReason).toBe('stop');

    const gap = closedOf(stepDirect(position, candle(1, 105, 106, 104, 105), SLIP));
    expect(gap.exitPrice).toBeCloseTo(105 * 1.001, 8);
  });

  it('sigue abierta si no toca nada, y no se muta la posición', () => {
    const position = openMarket(LONG);
    const snapshot = structuredClone(position);
    const result = stepDirect(position, candle(1, 100, 102, 99, 101), NO_SLIP);
    expect('position' in result).toBe(true);
    expect(position).toEqual(snapshot);
  });

  it('en la vela de apertura el TP no se evalúa pero el stop sí', () => {
    const position = openMarket(LONG);
    expect('position' in stepDirect(position, candle(0, 100, 106, 99, 105), NO_SLIP)).toBe(true);
    expect(closedOf(stepDirect(position, candle(0, 100, 106, 97, 105), NO_SLIP)).exitReason).toBe('stop');
  });

  it('nunca usa una vela futura: el resultado de una vela no cambia por las que vienen después', () => {
    const position = openMarket(LONG);
    const quiet = candle(1, 100, 102, 99, 101);
    const before = stepDirect(position, quiet, NO_SLIP);
    stepDirect(position, candle(2, 100, 200, 1, 150), NO_SLIP);
    expect(stepDirect(position, quiet, NO_SLIP)).toEqual(before);
    expect('position' in before).toBe(true);
  });
});

describe('entrada con orden límite', () => {
  const limitSignal: DirectSignal = { ...LONG, entry: { type: 'limit', price: 99 } };
  function pending(signal: DirectSignal = limitSignal): DirectPendingOrder {
    const result = openDirect(signal, CAPITAL, candle(0, 100, 101, 99.5, 100), SLIP, FILTERS, defaultRiskConfig);
    if (result.status !== 'pending') throw new Error('se esperaba una orden pendiente');
    return result.order;
  }

  it('no se llena si el precio solo la toca: no abre nada', () => {
    const order = pending();
    expect(stepDirectPending(order, candle(1, 100, 101, 99, 100), SLIP).status).toBe('pending');
    expect(stepDirectPending(order, candle(1, 100, 101, 99.5, 100), SLIP).status).toBe('pending');
  });

  it('se llena al precio de la límite con comisión maker si el precio la atraviesa', () => {
    const order = pending();
    const result = stepDirectPending(order, candle(1, 100, 101, 98.9, 100), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBe(99);
    expect(result.position.openedAt).toBe(HOUR);
    expect(result.position.quantity).toBe(order.quantity);
    expect(result.position.feesUsdt).toBeCloseTo(99 * order.quantity * SLIP.makerFeeRate, 10);
  });

  it('la vela del llenado evalúa el stop pero no el TP', () => {
    const order = pending();
    const fillCandle = candle(1, 100, 105, 97.5, 100);
    const result = stepDirectPending(order, fillCandle, SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(closedOf(stepDirect(result.position, fillCandle, SLIP)).exitReason).toBe('stop');
    const calm = candle(1, 100, 105, 98.9, 100);
    const filled = stepDirectPending(order, calm, SLIP);
    if (filled.status !== 'open') throw new Error('se esperaba el llenado');
    expect('position' in stepDirect(filled.position, calm, SLIP)).toBe(true);
  });

  it('corto: se llena solo si high supera la límite', () => {
    const order = pending({ ...SHORT, entry: { type: 'limit', price: 101 } });
    expect(stepDirectPending(order, candle(1, 100, 101, 99, 100), SLIP).status).toBe('pending');
    expect(stepDirectPending(order, candle(1, 100, 101.1, 99, 100), SLIP).status).toBe('open');
  });
});

describe('funding, cierres forzados y marca a mercado', () => {
  it('largo con tasa positiva paga; corto la cobra; tasa negativa al revés', () => {
    const long = openMarket(LONG);
    const short = openMarket(SHORT);
    const paid = applyDirectFunding(long, { rate: 0.0001, markPrice: 100 });
    expect(paid.fundingUsdt).toBeCloseTo(-long.quantity * 100 * 0.0001, 10);
    expect(applyDirectFunding(short, { rate: 0.0001, markPrice: 100 }).fundingUsdt).toBeGreaterThan(0);
    expect(applyDirectFunding(long, { rate: -0.0001, markPrice: 100 }).fundingUsdt).toBeGreaterThan(0);
    expect(long.fundingUsdt).toBe(0);
  });

  it('el funding entra en el neto y en R al cerrar', () => {
    const position = applyDirectFunding(openMarket(LONG), { rate: 0.001, markPrice: 100 });
    const closed = closedOf(stepDirect(position, candle(1, 101, 105, 100.5, 104), NO_SLIP));
    expect(closed.fundingUsdt).toBeLessThan(0);
    expect(closed.netPnlUsdt).toBeCloseTo(closed.grossPnlUsdt - closed.feesUsdt + closed.fundingUsdt, 10);
    expect(closed.rMultiple).toBeCloseTo(closed.netPnlUsdt / closed.riskUsdt, 10);
  });

  it('cierre a la apertura y al cierre de la vela, a mercado con deslizamiento', () => {
    const position = openMarket(LONG, SLIP);
    const c = candle(3, 101, 102, 100, 101.5);
    const atOpen = closeDirectAtOpen(position, c, 'close_signal', SLIP);
    expect(atOpen.closedAt).toBe(c.openTime);
    expect(atOpen.exitPrice).toBeCloseTo(101 * 0.999, 8);
    const atClose = closeDirectAtClose(position, c, 'end_of_data', SLIP);
    expect(atClose.closedAt).toBe(c.closeTime + 1);
    expect(atClose.exitReason).toBe('end_of_data');
    expect(atClose.exitPrice).toBeCloseTo(101.5 * 0.999, 8);
  });

  it('marca a mercado: ganancia no realizada menos comisiones pagadas más funding', () => {
    const position = applyDirectFunding(openMarket(LONG), { rate: 0.0001, markPrice: 100 });
    const expected = (102 - 100) * position.quantity - position.feesUsdt + position.fundingUsdt;
    expect(markDirectToMarket(position, 102)).toBeCloseTo(expected, 10);
    const short = openMarket(SHORT);
    expect(markDirectToMarket(short, 98)).toBeCloseTo(2 * short.quantity - short.feesUsdt, 10);
  });
});

describe('límite que nunca se llena', () => {
  const limitSignal: DirectSignal = { ...LONG, entry: { type: 'limit', price: 99 } };

  it('sigue pendiente, idéntica y sin costos mientras el precio no la atraviesa', () => {
    const opened = openDirect(limitSignal, CAPITAL, candle(0, 100, 101, 99.5, 100), SLIP, FILTERS, defaultRiskConfig);
    if (opened.status !== 'pending') throw new Error('se esperaba una orden pendiente');
    const snapshot = structuredClone(opened.order);
    let order = opened.order;
    for (let hour = 1; hour <= 50; hour += 1) {
      const result = stepDirectPending(order, candle(hour, 101, 103, 99, 101), SLIP);
      expect(result.status).toBe('pending');
      if (result.status !== 'pending') return;
      order = result.order;
    }
    expect(order).toEqual(snapshot);
    expect(order).not.toHaveProperty('feesUsdt');
  });

  it('corto: una límite por encima que el precio nunca supera sigue pendiente', () => {
    const shortLimit: DirectSignal = { ...SHORT, entry: { type: 'limit', price: 101 } };
    const opened = openDirect(shortLimit, CAPITAL, candle(0, 100, 100.5, 99.5, 100), SLIP, FILTERS, defaultRiskConfig);
    if (opened.status !== 'pending') throw new Error('se esperaba una orden pendiente');
    expect(stepDirectPending(opened.order, candle(1, 100, 101, 99, 100), SLIP)).toEqual({ status: 'pending', order: opened.order });
  });
});

describe('filtros distintos por par', () => {
  const ETH: SymbolFilters = { symbol: 'ETHUSDT', tickSize: 0.1, tickDecimals: 1, stepSize: 0.01, stepDecimals: 2, minQty: 0.01, minNotional: 20 };
  const ethSignal: DirectSignal = { symbol: 'ETHUSDT', side: 'long', entry: { type: 'market' }, stopPrice: 1980, takeProfitPrice: 2040 };
  const c = candle(0, 2000, 2010, 1990, 2000);

  it('redondea la cantidad hacia abajo al stepSize de cada par (0.04 en ETH, 0.476 en SOL con el mismo riesgo)', () => {
    const eth = openDirect(ethSignal, CAPITAL, c, NO_SLIP, ETH, defaultRiskConfig);
    if (eth.status !== 'open') throw new Error('se esperaba abrir ETH');
    // riesgo 1 USDT / (20 + 0.0005 * 3980 = 21.99) = 0.04547 -> 0.04
    expect(eth.position.quantity).toBe(0.04);
    expect(eth.position.symbol).toBe('ETHUSDT');
    const sol = openMarket(LONG);
    expect(sol.quantity).toBe(0.476);
  });

  it('rechaza por minNotional cuando el valor queda debajo del mínimo del par', () => {
    const strict = { ...ETH, minNotional: 100 };
    expect(openDirect(ethSignal, CAPITAL, c, NO_SLIP, strict, defaultRiskConfig)).toMatchObject({ status: 'rejected', code: 'min_notional' });
    const solStrict = { ...FILTERS, minNotional: 50 };
    expect(openDirect(LONG, CAPITAL, candle(0, 100, 101, 99, 100), NO_SLIP, solStrict, defaultRiskConfig)).toMatchObject({ code: 'min_notional' });
  });

  it('rechaza por minQty con un stepSize grueso que deja la cantidad en cero', () => {
    const coarse = { ...ETH, stepSize: 0.1, stepDecimals: 1, minQty: 0.1 };
    expect(openDirect(ethSignal, CAPITAL, c, NO_SLIP, coarse, defaultRiskConfig)).toMatchObject({ status: 'rejected', code: 'min_qty' });
  });

  it('la cantidad es siempre múltiplo del stepSize y los precios de stop y TP quedan como los pidió la señal', () => {
    for (const stop of [99, 98.5, 98, 97, 95]) {
      const result = openDirect({ ...LONG, stopPrice: stop }, CAPITAL, candle(0, 100, 101, 99, 100), NO_SLIP, FILTERS, defaultRiskConfig);
      if (result.status !== 'open') continue;
      expect(Math.round(result.position.quantity * 1000)).toBeCloseTo(result.position.quantity * 1000, 6);
      expect(result.position.stopPrice).toBe(stop);
      expect(result.position.takeProfitPrice).toBe(104);
    }
  });

  it('la cantidad con riesgo por operación nunca supera el riesgo permitido (2% de 50 = 1 USDT)', () => {
    const position = openMarket(LONG, SLIP);
    expect(position.riskUsdt).toBeLessThanOrEqual(1);
  });
});

describe('gap extremo más allá de la liquidación estimada', () => {
  // Stop ajustado (99) a 100: 0.909 unidades, 90.9 USDT de valor, 2x, margen 45.45, liquidación estimada 50.51.
  const tight: DirectSignal = { ...LONG, stopPrice: 99 };

  it('largo: el gap más allá de la liquidación corta la pérdida bruta en el margen, motivo liquidation', () => {
    const opened = openDirect(tight, CAPITAL, candle(0, 100, 100.5, 99.5, 100), NO_SLIP, FILTERS, defaultRiskConfig);
    if (opened.status !== 'open') throw new Error('se esperaba abrir');
    expect(opened.position.quantity).toBe(0.909);
    expect(opened.position.marginUsdt).toBeCloseTo(45.45, 6);
    const closed = closedOf(stepDirect(opened.position, candle(1, 40, 41, 39, 40), NO_SLIP));
    expect(closed.exitReason).toBe('liquidation');
    expect(closed.grossPnlUsdt).toBeCloseTo(-45.45, 6);
    expect(closed.netPnlUsdt).toBeCloseTo(-45.45 - closed.feesUsdt + closed.fundingUsdt, 10);
    expect(closed.netPnlUsdt).toBeGreaterThan(-CAPITAL);
  });

  it('corto: espejo, la pérdida bruta se corta en el margen', () => {
    const shortTight: DirectSignal = { ...SHORT, stopPrice: 101 };
    const opened = openDirect(shortTight, CAPITAL, candle(0, 100, 100.5, 99.5, 100), NO_SLIP, FILTERS, defaultRiskConfig);
    if (opened.status !== 'open') throw new Error('se esperaba abrir');
    const closed = closedOf(stepDirect(opened.position, candle(1, 160, 161, 159, 160), NO_SLIP));
    expect(closed.exitReason).toBe('liquidation');
    expect(closed.grossPnlUsdt).toBeCloseTo(-opened.position.marginUsdt, 10);
  });

  it('un stop normal, antes de la liquidación, no se marca como liquidation', () => {
    const closed = closedOf(stepDirect(openMarket(LONG), candle(1, 100, 100.5, 97.5, 98), NO_SLIP));
    expect(closed.exitReason).toBe('stop');
  });

  it('el TP nunca es liquidación', () => {
    const closed = closedOf(stepDirect(openMarket(LONG), candle(1, 101, 105, 100.5, 104), NO_SLIP));
    expect(closed.exitReason).toBe('take_profit');
  });
});

describe('límite evaluada en la vela de la orden y ejecutable en el acto', () => {
  const limit99: DirectSignal = { ...LONG, entry: { type: 'limit', price: 99 } };

  it('si la vela de la orden atraviesa la límite, openDirect devuelve open a su precio con maker', () => {
    const result = openDirect(limit99, CAPITAL, candle(0, 100, 101, 98.5, 100), SLIP, FILTERS, defaultRiskConfig);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBe(99);
    expect(result.position.openedAt).toBe(0);
    expect(result.position.feesUsdt).toBeCloseTo(99 * result.position.quantity * SLIP.makerFeeRate, 10);
  });

  it('compra límite por encima de la apertura: llena a la apertura con deslizamiento y taker', () => {
    const above: DirectSignal = { ...LONG, entry: { type: 'limit', price: 101 } };
    const result = openDirect(above, CAPITAL, candle(0, 100, 101.5, 99.5, 100), SLIP, FILTERS, defaultRiskConfig);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBeCloseTo(100.1, 8);
    expect(result.position.feesUsdt).toBeCloseTo(100.1 * result.position.quantity * SLIP.takerFeeRate, 10);
  });

  it('el deslizamiento nunca lleva la entrada más allá de la límite', () => {
    const near: DirectSignal = { ...LONG, entry: { type: 'limit', price: 100.05 } };
    const result = openDirect(near, CAPITAL, candle(0, 100, 101, 99.5, 100), SLIP, FILTERS, defaultRiskConfig);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBe(100.05);
  });

  it('venta límite por debajo de la apertura: llena a la apertura con deslizamiento', () => {
    const below: DirectSignal = { ...SHORT, entry: { type: 'limit', price: 99 } };
    const result = openDirect(below, CAPITAL, candle(0, 100, 100.5, 98.5, 100), SLIP, FILTERS, defaultRiskConfig);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBeCloseTo(99.9, 8);
  });

  it('gap a través de una límite pendiente: llena a la apertura como taker', () => {
    const placed = openDirect(limit99, CAPITAL, candle(0, 100, 101, 99.5, 100), SLIP, FILTERS, defaultRiskConfig);
    if (placed.status !== 'pending') throw new Error('se esperaba una orden pendiente');
    expect(placed.order.placedAt).toBe(0);
    const result = stepDirectPending(placed.order, candle(1, 97, 98, 96, 97), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBeCloseTo(97.097, 8);
    expect(result.position.feesUsdt).toBeCloseTo(97.097 * placed.order.quantity * SLIP.takerFeeRate, 10);
  });

  it('una límite que entra y toca el stop en la misma vela da R cercano a -1 (maker en la entrada, taker y deslizamiento en el stop)', () => {
    const c = candle(0, 100, 101, 97.5, 98);
    const result = openDirect(limit99, CAPITAL, c, NO_SLIP, FILTERS, defaultRiskConfig);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    const closed = closedOf(stepDirect(result.position, c, NO_SLIP));
    expect(closed.exitReason).toBe('stop');
    expect(closed.rMultiple).toBeGreaterThan(-1);
    expect(closed.rMultiple).toBeLessThan(-0.95);
  });
});

describe('liquidación en cierres forzados y orden pendiente con margen', () => {
  const tight: DirectSignal = { ...LONG, stopPrice: 99 };

  it('cierre forzado más allá de la liquidación: pérdida bruta = -margen y el funding suma al neto', () => {
    const opened = openDirect(tight, CAPITAL, candle(0, 100, 100.5, 99.5, 100), NO_SLIP, FILTERS, defaultRiskConfig);
    if (opened.status !== 'open') throw new Error('se esperaba abrir');
    const position = applyDirectFunding(opened.position, { rate: 0.0001, markPrice: 100 });
    const closed = closeDirectAtClose(position, candle(1, 45, 46, 40, 40), 'end_of_data', NO_SLIP);
    expect(closed.exitReason).toBe('liquidation');
    expect(closed.grossPnlUsdt).toBeCloseTo(-45.45, 6);
    expect(closed.fundingUsdt).toBeCloseTo(-0.00909, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(-45.45 - closed.feesUsdt - 0.00909, 6);
    expect(closeDirectAtOpen(position, candle(1, 40, 41, 39, 40), 'close_signal', NO_SLIP).exitReason).toBe('liquidation');
  });

  it('cierre forzado antes de la liquidación no es liquidación', () => {
    const closed = closeDirectAtClose(openMarket(LONG), candle(1, 99, 100, 90, 95), 'end_of_data', NO_SLIP);
    expect(closed.exitReason).toBe('end_of_data');
    expect(closed.grossPnlUsdt).toBeCloseTo(-5 * 0.476, 8);
  });

  it('la orden pendiente guarda margen, liquidación y vela en que se puso', () => {
    const result = openDirect({ ...LONG, entry: { type: 'limit', price: 99 } }, CAPITAL, candle(7, 100, 101, 99.5, 100), SLIP, FILTERS, defaultRiskConfig);
    if (result.status !== 'pending') throw new Error('se esperaba una orden pendiente');
    expect(result.order.placedAt).toBe(7 * HOUR);
    expect(result.order.marginUsdt).toBeGreaterThan(0);
    expect(result.order.liquidationPrice).toBeLessThan(99);
    const filled = stepDirectPending(result.order, candle(8, 100, 101, 98, 100), SLIP);
    if (filled.status !== 'open') throw new Error('se esperaba el llenado');
    expect(filled.position.marginUsdt).toBe(result.order.marginUsdt);
    expect(filled.position.liquidationPrice).toBe(result.order.liquidationPrice);
  });

  it('venta límite ejecutable en el acto: comisión taker sobre la apertura con deslizamiento', () => {
    const result = openDirect({ ...SHORT, entry: { type: 'limit', price: 99 } }, CAPITAL, candle(0, 100, 100.5, 98.5, 100), SLIP, FILTERS, defaultRiskConfig);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.feesUsdt).toBeCloseTo(99.9 * result.position.quantity * SLIP.takerFeeRate, 10);
  });
});

describe('cuentas exactas a mano', () => {
  it('largo con TP y funding: bruto, comisiones, funding, neto y R', () => {
    // entrada 100, cantidad 0.476, riesgo 0.476 * 2.099 = 0.999124
    const position = applyDirectFunding(openMarket(LONG), { rate: 0.0001, markPrice: 100 });
    expect(position.quantity).toBe(0.476);
    expect(position.riskUsdt).toBeCloseTo(0.999124, 8);
    const closed = closedOf(stepDirect(position, candle(1, 101, 105, 100.5, 104), NO_SLIP));
    expect(closed.grossPnlUsdt).toBeCloseTo(1.904, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.0238 + 0.0099008, 8);
    expect(closed.fundingUsdt).toBeCloseTo(-0.00476, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(1.8655392, 8);
    expect(closed.rMultiple).toBeCloseTo(1.8655392 / 0.999124, 8);
  });

  it('corto con TP: bruto, comisiones, neto y R', () => {
    // entrada 100, cantidad 0.475, riesgo 0.475 * 2.101 = 0.997975
    const position = openMarket(SHORT);
    expect(position.quantity).toBe(0.475);
    expect(position.riskUsdt).toBeCloseTo(0.997975, 8);
    const closed = closedOf(stepDirect(position, candle(1, 99, 99.5, 95, 96), NO_SLIP));
    expect(closed.grossPnlUsdt).toBeCloseTo(1.9, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.02375 + 0.00912, 8);
    expect(closed.fundingUsdt).toBe(0);
    expect(closed.netPnlUsdt).toBeCloseTo(1.86713, 8);
    expect(closed.rMultiple).toBeCloseTo(1.86713 / 0.997975, 8);
  });

  it('corto con stop exacto sin deslizamiento: pierde justo 1R', () => {
    const closed = closedOf(stepDirect(openMarket(SHORT), candle(1, 100, 102.5, 99.5, 102), NO_SLIP));
    expect(closed.grossPnlUsdt).toBeCloseTo(-0.95, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.02375 + 0.024225, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(-0.997975, 8);
    expect(closed.rMultiple).toBeCloseTo(-1, 8);
  });

  it('largo con stop exacto sin deslizamiento: pierde justo 1R', () => {
    const closed = closedOf(stepDirect(openMarket(LONG), candle(1, 100, 100.5, 97.5, 98), NO_SLIP));
    expect(closed.netPnlUsdt).toBeCloseTo(-0.999124, 8);
    expect(closed.rMultiple).toBeCloseTo(-1, 8);
  });
});
