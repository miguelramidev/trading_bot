// Prueba el simulador de operación directa del backtest (TB-31, TB-34) con velas armadas a mano: TP, stop, ambos en la misma
// vela, salto del stop, entrada límite con su vencimiento y la cancelación por el stop, long y short, funding, cierres
// forzados e inmutabilidad. La cantidad llega ya calculada en la orden (la arma el test con `risk/`, como la señal en el motor).
import { describe, expect, it } from 'vitest';
import { defaultRiskConfig } from '../config/risk.js';
import type { SymbolFilters } from '../exchange/types.js';
import { calculatePositionSize } from '../risk/position-size.js';
import {
  applyDirectFunding,
  closeDirectAtClose,
  closeDirectAtOpen,
  markDirectToMarket,
  openDirect,
  stepDirect,
  stepDirectPending,
} from './direct-sim.js';
import type { Costs, DirectOrder, DirectPendingOrder, DirectPosition, DirectSignal, SimCandle } from './types.js';

const HOUR = 3_600_000;
const NO_SLIP: Costs = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0 };
const SLIP: Costs = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.001 };
const FILTERS: SymbolFilters = { symbol: 'SOLUSDT', tickSize: 0.01, tickDecimals: 2, stepSize: 0.001, stepDecimals: 3, minQty: 0.001, minNotional: 5 };
/** Con 50 USDT y 2% de riesgo: 1 USDT a perder al stop. */
const CAPITAL = 50;
/** Vence mucho después de las velas de los tests, salvo que el test pida otra cosa. */
const FAR = 1000 * HOUR;

function candle(hour: number, open: number, high: number, low: number, close: number): SimCandle {
  return { openTime: hour * HOUR, closeTime: hour * HOUR + HOUR - 1, open, high, low, close };
}

const limit = (price: number) => ({ type: 'limit', price }) as const;
const LONG: DirectSignal = { symbol: 'SOLUSDT', side: 'long', entry: limit(100), stopPrice: 98, takeProfitPrice: 104, takeProfitOrder: 'limit' };
const SHORT: DirectSignal = { symbol: 'SOLUSDT', side: 'short', entry: limit(100), stopPrice: 102, takeProfitPrice: 96, takeProfitOrder: 'limit' };

/** La orden ya dimensionada, con la cantidad que calcula `risk/` al precio de la límite (lo que hace `planBreakout`). */
function orderOf(
  signal: DirectSignal,
  over: { capital?: number; filters?: SymbolFilters; validUntil?: number; marketRef?: number } = {},
): DirectOrder {
  const { capital = CAPITAL, filters = FILTERS, validUntil = FAR, marketRef = 100 } = over;
  // Con entrada a mercado el motor dimensiona con el precio de referencia (el cierre de la vela de la decisión).
  const entry = signal.entry.type === 'limit' ? signal.entry.price : marketRef;
  const size = calculatePositionSize({ capital, entry, stop: signal.stopPrice, side: signal.side, filters, config: defaultRiskConfig });
  if (!size.ok) throw new Error(`risk/ rechazó la señal del test: ${size.code}`);
  return { signal, filters, quantity: size.quantity, riskUsdt: size.riskUsdt, marginUsdt: size.margin, liquidationPrice: size.liquidationPrice, validUntil };
}

/** Posición abierta a 100 en la vela de la orden: la vela atraviesa la límite y se llena a su precio, como maker. */
function openAt(signal: DirectSignal, costs: Costs = NO_SLIP, hour = 0): DirectPosition {
  const result = openDirect(orderOf(signal), candle(hour, 100, 100.5, 99.5, 100), costs);
  if (result.status !== 'open') throw new Error(`se esperaba una posición abierta y salió ${result.status}`);
  return result.position;
}

/** Orden pendiente puesta en la vela 0 (la vela no atraviesa la límite). */
function pending(signal: DirectSignal, validUntil = FAR): DirectPendingOrder {
  const result = openDirect(orderOf(signal, { validUntil }), candle(0, 100, 101, 99.5, 100), SLIP);
  if (result.status !== 'pending') throw new Error('se esperaba una orden pendiente');
  return result.order;
}

function closedOf(result: ReturnType<typeof stepDirect>) {
  if (!('closed' in result)) throw new Error('se esperaba un cierre');
  return result.closed;
}

describe('openDirect', () => {
  it('abre al precio de la límite con comisión maker y la cantidad de la orden', () => {
    const order = orderOf(LONG);
    const long = openAt(LONG, SLIP);
    expect(long.entryPrice).toBe(100);
    expect(long.quantity).toBe(order.quantity);
    expect(long.quantity / FILTERS.stepSize).toBeCloseTo(Math.round(long.quantity / FILTERS.stepSize), 6);
    expect(long.feesUsdt).toBeCloseTo(long.entryPrice * long.quantity * SLIP.makerFeeRate, 10);
    expect(long.riskUsdt).toBe(order.riskUsdt);
    expect(long.riskUsdt).toBeLessThanOrEqual(CAPITAL * defaultRiskConfig.riskPerTrade);
    expect(long.openedAt).toBe(0);
    expect(openAt(SHORT, SLIP).entryPrice).toBe(100);
  });

  it('no recalcula la cantidad con el precio de llenado: llena a la apertura con deslizamiento y la cantidad es la de la orden', () => {
    const order = orderOf({ ...LONG, entry: limit(101) });
    const result = openDirect(order, candle(0, 100, 101.5, 99.5, 100), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBeCloseTo(100.1, 8);
    expect(result.position.quantity).toBe(order.quantity);
  });

  it('con la límite sin atravesar deja la orden pendiente, con la vela en que se puso, y no abre nada', () => {
    const order = orderOf({ ...LONG, entry: limit(99) });
    const result = openDirect(order, candle(3, 100, 101, 99.5, 100), SLIP);
    if (result.status !== 'pending') throw new Error('se esperaba una orden pendiente');
    expect(result.order).toEqual({ ...order, placedAt: 3 * HOUR });
  });

  it('largo: si la vela abre en el stop o más allá, se cancela sin abrir nada (gap_through_stop)', () => {
    const order = orderOf(LONG);
    expect(openDirect(order, candle(0, 98, 99, 97, 98), SLIP)).toEqual({ status: 'cancelled', code: 'gap_through_stop' });
    expect(openDirect(order, candle(0, 97, 99.5, 96, 99), SLIP)).toEqual({ status: 'cancelled', code: 'gap_through_stop' });
    expect(openDirect(order, candle(0, 98.01, 99, 97, 98.5), SLIP).status).toBe('open');
  });

  it('corto: espejo, la vela que abre en el stop o por encima cancela', () => {
    const order = orderOf(SHORT);
    expect(openDirect(order, candle(0, 102, 103, 101, 102), SLIP)).toEqual({ status: 'cancelled', code: 'gap_through_stop' });
    expect(openDirect(order, candle(0, 103, 104, 102, 103), SLIP)).toEqual({ status: 'cancelled', code: 'gap_through_stop' });
    expect(openDirect(order, candle(0, 101.99, 103, 101, 102), SLIP).status).toBe('open');
  });

  it('no muta la orden recibida', () => {
    const order = orderOf(LONG);
    const snapshot = structuredClone(order);
    openDirect(order, candle(0, 100, 101, 99, 100), SLIP);
    expect(order).toEqual(snapshot);
  });
});

describe('stepDirect: salidas', () => {
  it('largo: el TP se llena si el precio lo atraviesa, con comisión maker y sin deslizamiento', () => {
    const position = openAt(LONG, SLIP);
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
    const position = openAt(LONG);
    const result = stepDirect(position, candle(1, 101, 104, 100.5, 103), NO_SLIP);
    expect('position' in result).toBe(true);
  });

  it('largo: el stop sale a mercado con deslizamiento y comisión taker; pierde cerca de 1R', () => {
    const position = openAt(LONG, SLIP);
    const closed = closedOf(stepDirect(position, candle(1, 100, 100.5, 97.5, 98), SLIP));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(98 * 0.999, 8);
    expect(closed.feesUsdt).toBeCloseTo(position.feesUsdt + closed.exitPrice * position.quantity * SLIP.takerFeeRate, 10);
    expect(closed.netPnlUsdt).toBeLessThan(0);
    expect(closed.rMultiple).toBeLessThan(-1);
    expect(closed.rMultiple).toBeGreaterThan(-1.2);
  });

  it('si el stop y el TP se tocan en la misma vela, gana el stop', () => {
    const position = openAt(LONG);
    const closed = closedOf(stepDirect(position, candle(1, 100, 106, 97, 103), NO_SLIP));
    expect(closed.exitReason).toBe('stop');
    expect(closed.netPnlUsdt).toBeLessThan(0);
  });

  it('gap a través del stop: sale en la apertura con deslizamiento, peor que el stop', () => {
    const position = openAt(LONG, SLIP);
    const closed = closedOf(stepDirect(position, candle(1, 95, 96, 94, 95), SLIP));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(95 * 0.999, 8);
    expect(closed.rMultiple).toBeLessThan(-2);
  });

  it('gap a favor del TP: el TP se llena al precio del TP (límite, sin mejora de precio)', () => {
    const position = openAt(LONG);
    const closed = closedOf(stepDirect(position, candle(1, 110, 111, 109, 110), NO_SLIP));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBe(104);
  });

  it('corto: espejo con TP, stop y gap', () => {
    const position = openAt(SHORT, SLIP);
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
    const position = openAt(LONG);
    const snapshot = structuredClone(position);
    const result = stepDirect(position, candle(1, 100, 102, 99, 101), NO_SLIP);
    expect('position' in result).toBe(true);
    expect(position).toEqual(snapshot);
  });

  it('en la vela de apertura el TP no se evalúa pero el stop sí', () => {
    const position = openAt(LONG);
    expect('position' in stepDirect(position, candle(0, 100, 106, 99, 105), NO_SLIP)).toBe(true);
    expect(closedOf(stepDirect(position, candle(0, 100, 106, 97, 105), NO_SLIP)).exitReason).toBe('stop');
  });

  it('nunca usa una vela futura: el resultado de una vela no cambia por las que vienen después', () => {
    const position = openAt(LONG);
    const quiet = candle(1, 100, 102, 99, 101);
    const before = stepDirect(position, quiet, NO_SLIP);
    stepDirect(position, candle(2, 100, 200, 1, 150), NO_SLIP);
    expect(stepDirect(position, quiet, NO_SLIP)).toEqual(before);
    expect('position' in before).toBe(true);
  });
});

describe('entrada con orden límite', () => {
  const limitSignal: DirectSignal = { ...LONG, entry: limit(99) };

  it('no se llena si el precio solo la toca: no abre nada', () => {
    const order = pending(limitSignal);
    expect(stepDirectPending(order, candle(1, 100, 101, 99, 100), SLIP).status).toBe('pending');
    expect(stepDirectPending(order, candle(1, 100, 101, 99.5, 100), SLIP).status).toBe('pending');
  });

  it('se llena al precio de la límite con comisión maker si el precio la atraviesa', () => {
    const order = pending(limitSignal);
    const result = stepDirectPending(order, candle(1, 100, 101, 98.9, 100), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBe(99);
    expect(result.position.openedAt).toBe(HOUR);
    expect(result.position.quantity).toBe(order.quantity);
    expect(result.position.feesUsdt).toBeCloseTo(99 * order.quantity * SLIP.makerFeeRate, 10);
  });

  it('la vela del llenado evalúa el stop pero no el TP', () => {
    const order = pending(limitSignal);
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
    const order = pending({ ...SHORT, entry: limit(101) });
    expect(stepDirectPending(order, candle(1, 100, 101, 99, 100), SLIP).status).toBe('pending');
    expect(stepDirectPending(order, candle(1, 100, 101.1, 99, 100), SLIP).status).toBe('open');
  });
});

describe('vencimiento y cancelación de la orden pendiente', () => {
  const signal: DirectSignal = { ...LONG, entry: limit(99) };

  it('vence en la primera vela que abre en validUntil o después, aunque el precio la atravesaría', () => {
    const order = pending(signal, 3 * HOUR);
    expect(stepDirectPending(order, candle(2, 100, 101, 98.9, 100), SLIP).status).toBe('open');
    expect(stepDirectPending(order, candle(3, 100, 101, 98.9, 100), SLIP)).toEqual({ status: 'expired' });
    expect(stepDirectPending(order, candle(4, 100, 101, 98.9, 100), SLIP)).toEqual({ status: 'expired' });
  });

  it('la vela que vence no se cancela por el stop: el vencimiento se mira primero', () => {
    const order = pending(signal, 3 * HOUR);
    expect(stepDirectPending(order, candle(3, 97, 98, 96, 97), SLIP)).toEqual({ status: 'expired' });
  });

  it('largo: una vela que abre en el stop o más allá cancela la pendiente', () => {
    const order = pending(signal);
    expect(stepDirectPending(order, candle(1, 98, 99.5, 97, 99), SLIP)).toEqual({ status: 'cancelled', code: 'gap_through_stop' });
    expect(stepDirectPending(order, candle(1, 97, 98, 96, 97), SLIP)).toEqual({ status: 'cancelled', code: 'gap_through_stop' });
  });

  it('corto: espejo', () => {
    const order = pending({ ...SHORT, entry: limit(101) });
    expect(stepDirectPending(order, candle(1, 102, 103, 101.5, 102), SLIP)).toEqual({ status: 'cancelled', code: 'gap_through_stop' });
    expect(stepDirectPending(order, candle(1, 101.5, 103, 101, 102), SLIP).status).toBe('open');
  });

  it('si el precio cruza el stop dentro de la vela (sin abrir allá), la orden se llena y la vela evalúa el stop', () => {
    const order = pending(signal);
    const wick = candle(1, 100, 100.5, 97.5, 99);
    const result = stepDirectPending(order, wick, SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(closedOf(stepDirect(result.position, wick, SLIP)).exitReason).toBe('stop');
  });
});

describe('funding, cierres forzados y marca a mercado', () => {
  it('largo con tasa positiva paga; corto la cobra; tasa negativa al revés', () => {
    const long = openAt(LONG);
    const short = openAt(SHORT);
    const paid = applyDirectFunding(long, { rate: 0.0001, markPrice: 100 });
    expect(paid.fundingUsdt).toBeCloseTo(-long.quantity * 100 * 0.0001, 10);
    expect(applyDirectFunding(short, { rate: 0.0001, markPrice: 100 }).fundingUsdt).toBeGreaterThan(0);
    expect(applyDirectFunding(long, { rate: -0.0001, markPrice: 100 }).fundingUsdt).toBeGreaterThan(0);
    expect(long.fundingUsdt).toBe(0);
  });

  it('el funding entra en el neto y en R al cerrar', () => {
    const position = applyDirectFunding(openAt(LONG), { rate: 0.001, markPrice: 100 });
    const closed = closedOf(stepDirect(position, candle(1, 101, 105, 100.5, 104), NO_SLIP));
    expect(closed.fundingUsdt).toBeLessThan(0);
    expect(closed.netPnlUsdt).toBeCloseTo(closed.grossPnlUsdt - closed.feesUsdt + closed.fundingUsdt, 10);
    expect(closed.rMultiple).toBeCloseTo(closed.netPnlUsdt / closed.riskUsdt, 10);
  });

  it('cierre a la apertura y al cierre de la vela, a mercado con deslizamiento', () => {
    const position = openAt(LONG, SLIP);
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
    const position = applyDirectFunding(openAt(LONG), { rate: 0.0001, markPrice: 100 });
    const expected = (102 - 100) * position.quantity - position.feesUsdt + position.fundingUsdt;
    expect(markDirectToMarket(position, 102)).toBeCloseTo(expected, 10);
    const short = openAt(SHORT);
    expect(markDirectToMarket(short, 98)).toBeCloseTo(2 * short.quantity - short.feesUsdt, 10);
  });
});

describe('límite que nunca se llena', () => {
  const limitSignal: DirectSignal = { ...LONG, entry: limit(99) };

  it('sigue pendiente, idéntica y sin costos mientras el precio no la atraviesa', () => {
    const opened = openDirect(orderOf(limitSignal), candle(0, 100, 101, 99.5, 100), SLIP);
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
    const shortLimit: DirectSignal = { ...SHORT, entry: limit(101) };
    const opened = openDirect(orderOf(shortLimit), candle(0, 100, 100.5, 99.5, 100), SLIP);
    if (opened.status !== 'pending') throw new Error('se esperaba una orden pendiente');
    expect(stepDirectPending(opened.order, candle(1, 100, 101, 99, 100), SLIP)).toEqual({ status: 'pending', order: opened.order });
  });
});

describe('filtros distintos por par', () => {
  const ETH: SymbolFilters = { symbol: 'ETHUSDT', tickSize: 0.1, tickDecimals: 1, stepSize: 0.01, stepDecimals: 2, minQty: 0.01, minNotional: 20 };
  const ethSignal: DirectSignal = { symbol: 'ETHUSDT', side: 'long', entry: limit(2000), stopPrice: 1980, takeProfitPrice: 2040, takeProfitOrder: 'limit' };
  const c = candle(0, 2000, 2010, 1990, 2000);

  it('usa la cantidad de la orden, redondeada al stepSize de cada par (0.04 en ETH, 0.476 en SOL con el mismo riesgo)', () => {
    const eth = openDirect(orderOf(ethSignal, { filters: ETH }), c, NO_SLIP);
    if (eth.status !== 'open') throw new Error('se esperaba abrir ETH');
    // riesgo 1 USDT / (20 + 0.0005 * 3980 = 21.99) = 0.04547 -> 0.04
    expect(eth.position.quantity).toBe(0.04);
    expect(eth.position.symbol).toBe('ETHUSDT');
    expect(eth.position.filters).toBe(ETH);
    expect(openAt(LONG).quantity).toBe(0.476);
  });

  it('la cantidad es siempre múltiplo del stepSize y los precios de stop y TP quedan como los pidió la señal', () => {
    for (const stop of [99, 98.5, 98, 97, 95]) {
      const result = openDirect(orderOf({ ...LONG, stopPrice: stop }), candle(0, 100, 101, 99, 100), NO_SLIP);
      if (result.status !== 'open') throw new Error('se esperaba abrir');
      expect(Math.round(result.position.quantity * 1000)).toBeCloseTo(result.position.quantity * 1000, 6);
      expect(result.position.stopPrice).toBe(stop);
      expect(result.position.takeProfitPrice).toBe(104);
    }
  });

  it('la cantidad con riesgo por operación nunca supera el riesgo permitido (2% de 50 = 1 USDT)', () => {
    const position = openAt(LONG, SLIP);
    expect(position.riskUsdt).toBeLessThanOrEqual(1);
  });
});

describe('gap extremo más allá de la liquidación estimada', () => {
  // Stop ajustado (99) a 100: 0.909 unidades, 90.9 USDT de valor, 2x, margen 45.45, liquidación estimada 50.51.
  const tight: DirectSignal = { ...LONG, stopPrice: 99 };

  it('largo: el gap más allá de la liquidación corta la pérdida bruta en el margen, motivo liquidation', () => {
    const opened = openDirect(orderOf(tight), candle(0, 100, 100.5, 99.5, 100), NO_SLIP);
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
    const opened = openDirect(orderOf(shortTight), candle(0, 100, 100.5, 99.5, 100), NO_SLIP);
    if (opened.status !== 'open') throw new Error('se esperaba abrir');
    const closed = closedOf(stepDirect(opened.position, candle(1, 160, 161, 159, 160), NO_SLIP));
    expect(closed.exitReason).toBe('liquidation');
    expect(closed.grossPnlUsdt).toBeCloseTo(-opened.position.marginUsdt, 10);
  });

  it('un stop normal, antes de la liquidación, no se marca como liquidation', () => {
    const closed = closedOf(stepDirect(openAt(LONG), candle(1, 100, 100.5, 97.5, 98), NO_SLIP));
    expect(closed.exitReason).toBe('stop');
  });

  it('el TP nunca es liquidación', () => {
    const closed = closedOf(stepDirect(openAt(LONG), candle(1, 101, 105, 100.5, 104), NO_SLIP));
    expect(closed.exitReason).toBe('take_profit');
  });
});

describe('límite evaluada en la vela de la orden y ejecutable en el acto', () => {
  const limit99: DirectSignal = { ...LONG, entry: limit(99) };

  it('si la vela de la orden atraviesa la límite, openDirect devuelve open a su precio con maker', () => {
    const result = openDirect(orderOf(limit99), candle(0, 100, 101, 98.5, 100), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBe(99);
    expect(result.position.openedAt).toBe(0);
    expect(result.position.feesUsdt).toBeCloseTo(99 * result.position.quantity * SLIP.makerFeeRate, 10);
  });

  it('compra límite por encima de la apertura: llena a la apertura con deslizamiento y taker', () => {
    const above: DirectSignal = { ...LONG, entry: limit(101) };
    const result = openDirect(orderOf(above), candle(0, 100, 101.5, 99.5, 100), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBeCloseTo(100.1, 8);
    expect(result.position.feesUsdt).toBeCloseTo(100.1 * result.position.quantity * SLIP.takerFeeRate, 10);
  });

  it('el deslizamiento nunca lleva la entrada más allá de la límite', () => {
    const near: DirectSignal = { ...LONG, entry: limit(100.05) };
    const result = openDirect(orderOf(near), candle(0, 100, 101, 99.5, 100), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBe(100.05);
  });

  it('venta límite por debajo de la apertura: llena a la apertura con deslizamiento', () => {
    const below: DirectSignal = { ...SHORT, entry: limit(99) };
    const result = openDirect(orderOf(below), candle(0, 100, 100.5, 98.5, 100), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBeCloseTo(99.9, 8);
  });

  it('gap a través de una límite pendiente, sin llegar al stop: llena a la apertura como taker', () => {
    const placed = openDirect(orderOf(limit99), candle(0, 100, 101, 99.5, 100), SLIP);
    if (placed.status !== 'pending') throw new Error('se esperaba una orden pendiente');
    expect(placed.order.placedAt).toBe(0);
    const result = stepDirectPending(placed.order, candle(1, 98.5, 99, 98.2, 98.8), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBeCloseTo(98.5985, 8);
    expect(result.position.feesUsdt).toBeCloseTo(98.5985 * placed.order.quantity * SLIP.takerFeeRate, 10);
  });

  it('una límite que entra y toca el stop en la misma vela da R cercano a -1 (maker en la entrada, taker y deslizamiento en el stop)', () => {
    const c = candle(0, 100, 101, 97.5, 98);
    const result = openDirect(orderOf(limit99), c, NO_SLIP);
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
    const opened = openDirect(orderOf(tight), candle(0, 100, 100.5, 99.5, 100), NO_SLIP);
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
    const closed = closeDirectAtClose(openAt(LONG), candle(1, 99, 100, 90, 95), 'end_of_data', NO_SLIP);
    expect(closed.exitReason).toBe('end_of_data');
    expect(closed.grossPnlUsdt).toBeCloseTo(-5 * 0.476, 8);
  });

  it('la orden pendiente guarda margen, liquidación y vela en que se puso', () => {
    const result = openDirect(orderOf({ ...LONG, entry: limit(99) }), candle(7, 100, 101, 99.5, 100), SLIP);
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
    const result = openDirect(orderOf({ ...SHORT, entry: limit(99) }), candle(0, 100, 100.5, 98.5, 100), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.feesUsdt).toBeCloseTo(99.9 * result.position.quantity * SLIP.takerFeeRate, 10);
  });
});

describe('cuentas exactas a mano', () => {
  it('largo con TP y funding: bruto, comisiones, funding, neto y R', () => {
    // entrada 100, cantidad 0.476, riesgo 0.476 * 2.099 = 0.999124
    const position = applyDirectFunding(openAt(LONG), { rate: 0.0001, markPrice: 100 });
    expect(position.quantity).toBe(0.476);
    expect(position.riskUsdt).toBeCloseTo(0.999124, 8);
    const closed = closedOf(stepDirect(position, candle(1, 101, 105, 100.5, 104), NO_SLIP));
    expect(closed.grossPnlUsdt).toBeCloseTo(1.904, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.00952 + 0.0099008, 8);
    expect(closed.fundingUsdt).toBeCloseTo(-0.00476, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(1.8798192, 8);
    expect(closed.rMultiple).toBeCloseTo(1.8798192 / 0.999124, 8);
  });

  it('corto con TP: bruto, comisiones, neto y R', () => {
    // entrada 100, cantidad 0.475, riesgo 0.475 * 2.101 = 0.997975
    const position = openAt(SHORT);
    expect(position.quantity).toBe(0.475);
    expect(position.riskUsdt).toBeCloseTo(0.997975, 8);
    const closed = closedOf(stepDirect(position, candle(1, 99, 99.5, 95, 96), NO_SLIP));
    expect(closed.grossPnlUsdt).toBeCloseTo(1.9, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.0095 + 0.00912, 8);
    expect(closed.fundingUsdt).toBe(0);
    expect(closed.netPnlUsdt).toBeCloseTo(1.88138, 8);
    expect(closed.rMultiple).toBeCloseTo(1.88138 / 0.997975, 8);
  });

  // `risk/` dimensiona con la comisión de entrada taker; con la límite se paga maker, así que la pérdida queda un poco por debajo de 1R.
  it('corto con stop exacto sin deslizamiento: pierde un poco menos de 1R (entrada maker)', () => {
    const closed = closedOf(stepDirect(openAt(SHORT), candle(1, 100, 102.5, 99.5, 102), NO_SLIP));
    expect(closed.grossPnlUsdt).toBeCloseTo(-0.95, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.0095 + 0.024225, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(-0.983725, 8);
    expect(closed.rMultiple).toBeCloseTo(-0.983725 / 0.997975, 8);
  });

  it('largo con stop exacto sin deslizamiento: pierde un poco menos de 1R (entrada maker)', () => {
    const closed = closedOf(stepDirect(openAt(LONG), candle(1, 100, 100.5, 97.5, 98), NO_SLIP));
    expect(closed.netPnlUsdt).toBeCloseTo(-0.984844, 8);
    expect(closed.rMultiple).toBeCloseTo(-0.984844 / 0.999124, 8);
  });
});

// --- TB-34, parte 1: bordes del vencimiento y de la cancelación (agregado por el tester) ---

describe('bordes exactos de stepDirectPending', () => {
  const signal: DirectSignal = { ...LONG, entry: limit(99) };

  it('un milisegundo antes de validUntil sigue vigente; en validUntil vence', () => {
    const order = pending(signal, 3 * HOUR);
    const before = { ...candle(2, 100, 101, 98.9, 100), openTime: 3 * HOUR - 1 };
    expect(stepDirectPending(order, before, SLIP).status).toBe('open');
    expect(stepDirectPending(order, { ...before, openTime: 3 * HOUR }, SLIP)).toEqual({ status: 'expired' });
  });

  it('el vencimiento gana sobre el llenado, la cancelación por el stop y el gap a través de la límite, en largo y en corto', () => {
    const long = pending(signal, 5 * HOUR);
    expect(stepDirectPending(long, candle(5, 98.5, 99, 97, 98), SLIP)).toEqual({ status: 'expired' });
    expect(stepDirectPending(long, candle(5, 97, 98, 96, 97), SLIP)).toEqual({ status: 'expired' });
    const short = pending({ ...SHORT, entry: limit(101) }, 5 * HOUR);
    expect(stepDirectPending(short, candle(5, 101.5, 103, 101, 102), SLIP)).toEqual({ status: 'expired' });
    expect(stepDirectPending(short, candle(5, 102, 103, 101, 102), SLIP)).toEqual({ status: 'expired' });
  });

  it('largo: abrir exactamente en el stop cancela; un centavo por encima no cancela y llena en la apertura como taker', () => {
    const order = pending(signal);
    expect(stepDirectPending(order, candle(1, 98, 100, 97, 99), SLIP)).toEqual({ status: 'cancelled', code: 'gap_through_stop' });
    const result = stepDirectPending(order, candle(1, 98.01, 100, 97, 99), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBeCloseTo(98.01 * 1.001, 8);
    expect(result.position.feesUsdt).toBeCloseTo(result.position.entryPrice * result.position.quantity * SLIP.takerFeeRate, 10);
  });

  it('corto: abrir exactamente en el stop cancela; un centavo por debajo llena en la apertura con deslizamiento', () => {
    const order = pending({ ...SHORT, entry: limit(101) });
    expect(stepDirectPending(order, candle(1, 102, 103, 101, 102), SLIP)).toEqual({ status: 'cancelled', code: 'gap_through_stop' });
    const result = stepDirectPending(order, candle(1, 101.99, 103, 101, 102), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBeCloseTo(101.99 * 0.999, 8);
  });

  it('una pendiente que sigue pendiente devuelve la misma orden, sin cambios ni mutación', () => {
    const order = pending(signal);
    const snapshot = structuredClone(order);
    const result = stepDirectPending(order, candle(1, 100, 101, 99.5, 100), SLIP);
    expect(result).toEqual({ status: 'pending', order: snapshot });
    expect(order).toEqual(snapshot);
  });

  it('la límite exactamente tocada por el low (sin atravesar) no llena en largo ni en corto', () => {
    expect(stepDirectPending(pending(signal), candle(1, 100, 101, 99, 100), SLIP).status).toBe('pending');
    const short = pending({ ...SHORT, entry: limit(101) });
    expect(stepDirectPending(short, candle(1, 100, 101, 99.5, 100), SLIP).status).toBe('pending');
  });
});

describe('R de una entrada maker y un stop taker con deslizamiento, a mano', () => {
  it('largo 100 -> stop 98 con slippage 0,1%: salida 97,902, comisiones y R exactos', () => {
    // cantidad con 50 USDT, 2% de riesgo: la calcula risk/ (la orden la trae); salida = 98 x 0,999 = 97,902
    const position = openAt(LONG, SLIP);
    const closed = closedOf(stepDirect(position, candle(1, 99, 99.5, 97.5, 98), SLIP));
    expect(closed.exitPrice).toBeCloseTo(97.902, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(-2.098 * position.quantity, 8);
    expect(closed.feesUsdt).toBeCloseTo(position.quantity * (100 * 0.0002 + 97.902 * 0.0005), 8);
    expect(closed.rMultiple).toBeCloseTo(closed.netPnlUsdt / position.riskUsdt, 10);
    expect(closed.rMultiple).toBeLessThan(-1);
    expect(closed.rMultiple).toBeGreaterThan(-1.1);
  });
});

// --- TB-43, parte 2: entrada a mercado y TP a mercado (agregado por el tester) ---

describe('entrada a mercado', () => {
  const MKT_LONG: DirectSignal = { ...LONG, entry: { type: 'market' } };
  const MKT_SHORT: DirectSignal = { ...SHORT, entry: { type: 'market' } };

  it('largo: llena en la apertura con deslizamiento en contra y comisión taker, con la cantidad de la orden', () => {
    const order = orderOf(MKT_LONG);
    const result = openDirect(order, candle(2, 100, 100.5, 99.5, 100), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBeCloseTo(100.1, 8);
    expect(result.position.quantity).toBe(order.quantity);
    expect(result.position.feesUsdt).toBeCloseTo(100.1 * order.quantity * 0.0005, 10);
    expect(result.position.openedAt).toBe(2 * HOUR);
    expect(result.position.takeProfitOrder).toBe('limit');
  });

  it('corto: llena en la apertura con deslizamiento en contra (más bajo) y taker', () => {
    const order = orderOf(MKT_SHORT);
    const result = openDirect(order, candle(0, 100, 100.5, 99.5, 100), SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBeCloseTo(99.9, 8);
    expect(result.position.feesUsdt).toBeCloseTo(99.9 * order.quantity * 0.0005, 10);
  });

  it('sin deslizamiento llena exactamente en la apertura, aunque el precio no toque ninguna límite', () => {
    const result = openDirect(orderOf(MKT_LONG), candle(0, 101, 101.2, 100.9, 101), NO_SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(result.position.entryPrice).toBe(101);
  });

  it('largo: abrir en el stop o más allá cancela (gap_through_stop); un centavo por encima llena', () => {
    const order = orderOf(MKT_LONG);
    expect(openDirect(order, candle(0, 98, 99, 97, 98), SLIP)).toEqual({ status: 'cancelled', code: 'gap_through_stop' });
    expect(openDirect(order, candle(0, 97, 99, 96, 98), SLIP)).toEqual({ status: 'cancelled', code: 'gap_through_stop' });
    expect(openDirect(order, candle(0, 98.01, 99, 97, 98.5), SLIP).status).toBe('open');
  });

  it('corto: abrir en el stop o más allá cancela; un centavo por debajo llena', () => {
    const order = orderOf(MKT_SHORT);
    expect(openDirect(order, candle(0, 102, 103, 101, 102), SLIP)).toEqual({ status: 'cancelled', code: 'gap_through_stop' });
    expect(openDirect(order, candle(0, 103, 104, 102, 103), SLIP)).toEqual({ status: 'cancelled', code: 'gap_through_stop' });
    expect(openDirect(order, candle(0, 101.99, 103, 101, 102), SLIP).status).toBe('open');
  });

  it('nunca devuelve pending, sea cual sea la vela, y no muta la orden', () => {
    const order = orderOf(MKT_LONG, { validUntil: 0 });
    const snapshot = structuredClone(order);
    const candles = [
      candle(0, 100, 101, 99, 100),
      candle(0, 100, 100, 100, 100),
      candle(0, 110, 111, 109, 110),
      candle(0, 98, 99, 97, 98),
      candle(0, 50, 60, 40, 55),
    ];
    for (const c of candles) expect(openDirect(order, c, SLIP).status).not.toBe('pending');
    expect(order).toEqual(snapshot);
  });

  it('el stop de la misma vela de la entrada sí se evalúa (stepDirect)', () => {
    const c = candle(0, 100, 100.5, 97.5, 98);
    const result = openDirect(orderOf(MKT_LONG), c, SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect(closedOf(stepDirect(result.position, c, SLIP)).exitReason).toBe('stop');
  });
});

describe('stepDirectPending con entrada a mercado', () => {
  it('lanza error: una orden de mercado no queda pendiente', () => {
    const order = { ...orderOf({ ...LONG, entry: { type: 'market' } }), placedAt: 0 };
    expect(() => stepDirectPending(order, candle(1, 100, 101, 99, 100), SLIP)).toThrow('una entrada a mercado no queda pendiente');
  });
});

describe('take profit a mercado (taker)', () => {
  const TP_LONG: DirectSignal = { ...LONG, takeProfitOrder: 'market' };
  const TP_SHORT: DirectSignal = { ...SHORT, takeProfitOrder: 'market' };

  it('la posición conserva takeProfitOrder de la señal', () => {
    expect(openAt(TP_LONG).takeProfitOrder).toBe('market');
    expect(openAt(LONG).takeProfitOrder).toBe('limit');
  });

  it('largo: high == TP dispara (con límite no); sale al TP con deslizamiento y comisión taker', () => {
    const position = openAt(TP_LONG, SLIP);
    const closed = closedOf(stepDirect(position, candle(1, 101, 104, 100.5, 103), SLIP));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBeCloseTo(104 * 0.999, 8);
    expect(closed.closedAt).toBe(2 * HOUR);
    expect(closed.feesUsdt).toBeCloseTo(position.feesUsdt + 103.896 * position.quantity * 0.0005, 10);
    expect(closed.grossPnlUsdt).toBeCloseTo((103.896 - 100) * position.quantity, 8);
    // el mismo candle con TP límite no cierra
    expect('position' in stepDirect(openAt(LONG, SLIP), candle(1, 101, 104, 100.5, 103), SLIP)).toBe(true);
  });

  it('largo: un centavo por debajo del TP no dispara', () => {
    const result = stepDirect(openAt(TP_LONG), candle(1, 101, 103.99, 100.5, 103), NO_SLIP);
    expect('position' in result).toBe(true);
  });

  it('corto: low == TP dispara; sale al TP con deslizamiento en contra (más alto) y taker', () => {
    const position = openAt(TP_SHORT, SLIP);
    const closed = closedOf(stepDirect(position, candle(1, 99, 99.5, 96, 97), SLIP));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBeCloseTo(96 * 1.001, 8);
    expect(closed.feesUsdt).toBeCloseTo(position.feesUsdt + 96.096 * position.quantity * 0.0005, 10);
    expect(closed.grossPnlUsdt).toBeCloseTo((position.entryPrice - 96.096) * position.quantity, 8);
    expect('position' in stepDirect(position, candle(1, 99, 99.5, 96.01, 97), SLIP)).toBe(true);
  });

  it('si la vela abre más allá del TP no hay mejora: sale al precio del TP con deslizamiento, no a la apertura', () => {
    const long = closedOf(stepDirect(openAt(TP_LONG, SLIP), candle(1, 110, 111, 109, 110), SLIP));
    expect(long.exitPrice).toBeCloseTo(104 * 0.999, 8);
    const short = closedOf(stepDirect(openAt(TP_SHORT, SLIP), candle(1, 90, 91, 89, 90), SLIP));
    expect(short.exitPrice).toBeCloseTo(96 * 1.001, 8);
    expect(long.exitReason).toBe('take_profit');
    expect(short.exitReason).toBe('take_profit');
  });

  it('con stop y TP en la misma vela gana el stop, en largo y en corto', () => {
    expect(closedOf(stepDirect(openAt(TP_LONG), candle(1, 100, 106, 97, 103), NO_SLIP)).exitReason).toBe('stop');
    expect(closedOf(stepDirect(openAt(TP_SHORT), candle(1, 100, 103, 95, 99), NO_SLIP)).exitReason).toBe('stop');
  });

  it('en la vela del llenado el TP no se evalúa pero el stop sí', () => {
    const position = openAt(TP_LONG);
    expect('position' in stepDirect(position, candle(0, 100, 106, 99, 105), NO_SLIP)).toBe(true);
    expect(closedOf(stepDirect(position, candle(0, 100, 106, 97, 105), NO_SLIP)).exitReason).toBe('stop');
  });

  it('con entrada a mercado, el TP tampoco se evalúa en la vela de la entrada', () => {
    const c = candle(0, 100, 106, 99, 105);
    const result = openDirect(orderOf({ ...TP_LONG, entry: { type: 'market' } }), c, NO_SLIP);
    if (result.status !== 'open') throw new Error('se esperaba el llenado');
    expect('position' in stepDirect(result.position, c, NO_SLIP)).toBe(true);
  });

  it('el TP a mercado nunca es liquidación, ni con un gap enorme', () => {
    const tight: DirectSignal = { ...TP_LONG, stopPrice: 99, takeProfitPrice: 101 };
    const opened = openDirect(orderOf(tight), candle(0, 100, 100.5, 99.5, 100), NO_SLIP);
    if (opened.status !== 'open') throw new Error('se esperaba abrir');
    const closed = closedOf(stepDirect(opened.position, candle(1, 500, 600, 400, 500), NO_SLIP));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.grossPnlUsdt).toBeGreaterThan(0);
  });

  it('con takeProfitOrder limit todo sigue igual: maker, al precio del TP, sin deslizamiento', () => {
    const position = openAt(LONG, SLIP);
    const closed = closedOf(stepDirect(position, candle(1, 110, 111, 109, 110), SLIP));
    expect(closed.exitPrice).toBe(104);
    expect(closed.feesUsdt).toBeCloseTo(position.feesUsdt + 104 * position.quantity * 0.0002, 10);
  });

  it('no muta la posición', () => {
    const position = openAt(TP_LONG);
    const snapshot = structuredClone(position);
    stepDirect(position, candle(1, 101, 105, 100.5, 104), SLIP);
    expect(position).toEqual(snapshot);
  });
});
