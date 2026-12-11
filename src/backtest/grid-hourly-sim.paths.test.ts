// Prueba los dos recorridos de la vela de 5m del simulador del grid de 1h (`stepHourlyGrid`, TB-44 parte 6): el stop vale si lo toca cualquiera
// de los dos recorridos (O→H→L→C y O→L→H→C), el take profit solo si lo tocan los dos y ninguno toca el stop; con ambigüedad se toma el de menor
// neto; TP seguido de stop en el mismo recorrido cuenta como stop; con un solo TP no sale y sigue el estado de menor patrimonio al cierre; el precio de
// cruce usa el inventario de cada sub-tramo (el tramo se parte en los niveles que llena), así que un pico interior del PnL sí dispara. Incluye los dos
// casos de QA de la salida (TP por encima de +3% sin costo), el stop y el TP con un llenado dentro del tramo (largo, corto y 0), un sub-tramo que ya
// empieza en el umbral por la comisión maker, y una propiedad con velas y libros al azar. Los valores esperados están calculados a mano.
import { describe, expect, it } from 'vitest';
import type { HourlyGridPlan } from '../strategies/grid-hourly/types.js';
import { applyHourlyGridFunding, markHourlyGrid, openHourlyGrid, stepHourlyGrid, type HourlyGridClosed, type HourlyGridPosition } from './grid-hourly-sim.js';
import type { Costs, SimCandle } from './types.js';

/** Maker 0,1%, taker 0,2%, deslizamiento 0,1%. */
const COSTS: Costs = { makerFeeRate: 0.001, takerFeeRate: 0.002, slippageRate: 0.001 };
const T0 = Date.UTC(2024, 0, 10, 8, 0, 0);
const FIVE_MIN = 300_000;

function candle(open: number, high: number, low: number, close: number): SimCandle {
  return { openTime: T0, closeTime: T0 + FIVE_MIN - 1, open, high, low, close };
}

/** Plan de 4 grillas (90, 95, 100, 105, 110), una unidad por grilla, con el stop y el take profit que se pidan. */
function plan(stop: number, takeProfit: number): HourlyGridPlan {
  return {
    symbol: 'BTCUSDT',
    decidedAt: T0,
    lowerPrice: 90,
    upperPrice: 110,
    rangeWidthPct: 20 / 90,
    decisionClose: 100,
    grids: 4,
    levels: [90, 95, 100, 105, 110],
    quantityPerGrid: 1,
    notional: 380,
    leverage: 4,
    gridCapitalUsdt: 100,
    riskUsdt: Math.abs(stop),
    stopLossUsdt: stop,
    takeProfitUsdt: takeProfit,
    maxLossUsdt: 9,
    makerFeeRate: 0.001,
    hourly: { closedAt: T0, close: 100, adx: 15, emaFast: 100, emaSlow: 100, regime: 'grid', direction: 'ninguna' },
    rangeWindowHours: 24,
  };
}

/** Grid recién abierto en el nivel 100 (nivel vacío 100, posición 0) con ese stop y take profit. */
function fresh(stop: number, takeProfit: number): HourlyGridPosition {
  const result = openHourlyGrid(plan(stop, takeProfit), candle(100, 100, 100, 100));
  if (result.status !== 'open') throw new Error('se esperaba open');
  return result.position;
}

/** Largo de 1 comprado a 95 (caja −95, comisión 0,095) con ese stop y take profit. */
function longAt95(stop: number, takeProfit: number): HourlyGridPosition {
  return { ...fresh(stop, takeProfit), empty: 1, cash: -95, feesUsdt: 0.095, fills: 1 };
}

function closedOf(position: HourlyGridPosition, c: SimCandle): HourlyGridClosed {
  const result = stepHourlyGrid(position, c, COSTS);
  if (!('closed' in result)) throw new Error('se esperaba una salida y la posición sigue abierta');
  return result.closed;
}

function openOf(position: HourlyGridPosition, c: SimCandle): HourlyGridPosition {
  const result = stepHourlyGrid(position, c, COSTS);
  if (!('position' in result)) throw new Error(`se esperaba posición abierta y salió ${result.closed.exitReason}`);
  return result.position;
}

describe('stop: vale si lo toca cualquiera de los dos recorridos', () => {
  it('solo el recorrido que sube primero llega al stop: sale por stop, calculado a mano', () => {
    // Stop −1,1. Vela 100 / 106 / 94 / 100.
    // O→H→L→C: sube a 106, vende 105: caja 105, q = −1, comisión 0,105. A 106: 105 − 106 − 0,105 = −1,105 ≤ −1,1 ⇒ stop.
    // O→L→H→C: baja a 94, compra 95: a 94: −95 + 94 − 0,095 = −1,095 > −1,1. Sube a 106: vende 100 y 105 (caja 110, q = −1,
    //   comisiones 0,3): 110 − 106 − 0,3 = 3,7. Baja a 100: 9,7. Nunca llega al stop.
    // Cruce (q = −1): p = (−1,1 − (105 − 0,105)) ÷ (−1) = 105,995, entre 100 y 106. Compra a mercado: 105,995 × 1,001 = 106,100995.
    // Comisiones: 0,105 + 106,100995 × 0,002 = 0,31720199. Bruto: 105 − 106,100995 = −1,100995. Neto: −1,41819699.
    const closed = closedOf(fresh(-1.1, 100), candle(100, 106, 94, 100));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(106.100995, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.31720199, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(-1.100995, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(-1.41819699, 8);
    expect(closed.rMultiple).toBeCloseTo(-1.41819699 / 1.1, 8);
    expect(closed.closedAt).toBe(T0 + FIVE_MIN);
    expect(closed.filledOrders).toBe(1);
  });

  it('solo el recorrido que baja primero llega al stop: sale por stop, calculado a mano', () => {
    // Stop −1,5. Vela 100 / 106 / 93 / 100.
    // O→L→H→C: baja a 93, compra 95: −95 + 93 − 0,095 = −2,095 ≤ −1,5 ⇒ stop.
    // O→H→L→C: sube a 106, vende 105 (−1,105 > −1,5). Baja a 93: compra 100 y 95 (caja −90, q = 1, comisiones 0,3): −90 + 93 − 0,3 = 2,7. No toca.
    // Cruce (q = 1): p = −1,5 + 95 + 0,095 = 93,595, entre 93 y 100. Venta: 93,595 × 0,999 = 93,501405.
    // Comisiones: 0,095 + 93,501405 × 0,002 = 0,28200281. Bruto: −95 + 93,501405 = −1,498595. Neto: −1,78059781.
    const closed = closedOf(fresh(-1.5, 100), candle(100, 106, 93, 100));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(93.501405, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.28200281, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(-1.498595, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(-1.78059781, 8);
    expect(closed.rMultiple).toBeCloseTo(-1.78059781 / 1.5, 8);
  });

  it('si los dos recorridos llegan al stop con precios distintos, toma la salida de menor neto: aquí la del recorrido que baja primero', () => {
    // Stop −5,1. Vela 100 / 111 / 89 / 100. El cruce usa el inventario de cada sub-tramo.
    // O→H→L→C: sube a 111. 100→105 con q = 0 no hay PnL. Vende 105 (caja 105, q = −1, comisión 0,105). En 105→110: a 110 vale 105 − 110 − 0,105 = −5,105 ≤ −5,1.
    //   Cruce (q = −1): p = (−5,1 − 104,895) ÷ (−1) = 109,995, antes del 110. Compra: 109,995 × 1,001 = 110,104995. Comisiones 0,105 + 110,104995 × 0,002 = 0,32520999.
    //   Bruto 105 − 110,104995 = −5,104995. Neto −5,43020499.
    // O→L→H→C: baja a 89. 100→95 con q = 0. Compra 95 (caja −95, q = 1, comisión 0,095). En 95→90: a 90 vale −95 + 90 − 0,095 = −5,095 > −5,1: no cruza.
    //   Compra 90 (caja −185, q = 2, comisiones 0,185): ya al empezar el sub-tramo 90→89 vale −185 + 180 − 0,185 = −5,185 ≤ −5,1 ⇒ sale en 90.
    //   Venta: 90 × 0,999 = 89,91. Comisiones 0,185 + 89,91 × 2 × 0,002 = 0,54464. Bruto −185 + 179,82 = −5,18. Neto −5,72464, el menor.
    const closed = closedOf(fresh(-5.1, 100), candle(100, 111, 89, 100));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(89.91, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.54464, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(-5.18, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(-5.72464, 8);
    expect(closed.filledOrders).toBe(2);
  });

  it('si los dos recorridos llegan al stop con precios distintos, toma la salida de menor neto: aquí la del recorrido que sube primero', () => {
    // Stop −5,5. Vela 100 / 111 / 89 / 100.
    // O→H→L→C: sube a 111. Vende 105 (q = −1): a 110 vale −5,105 > −5,5, no cruza. Vende 110 (caja 215, q = −2, comisiones 0,215).
    //   En 110→111: a 110 vale 215 − 220 − 0,215 = −5,215 > −5,5; a 111 vale −7,215. Cruce (q = −2): p = (−5,5 − 214,785) ÷ (−2) = 110,1425.
    //   Compra: 110,1425 × 1,001 = 110,2526425. Comisiones 0,215 + 110,2526425 × 2 × 0,002 = 0,65601057. Bruto 215 − 220,505285 = −5,505285.
    //   Neto: −6,16129557, el menor.
    // O→L→H→C: baja a 89, compra 95 y 90 (caja −185, q = 2, comisiones 0,185). En 90→89 cruce p = (−5,5 + 185,185) ÷ 2 = 89,8425.
    //   Venta: 89,8425 × 0,999 = 89,7526575. Comisiones 0,185 + 89,7526575 × 2 × 0,002 = 0,54401063. Bruto −185 + 179,505315 = −5,494685. Neto −6,03869563.
    const closed = closedOf(fresh(-5.5, 100), candle(100, 111, 89, 100));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(110.2526425, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.65601057, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(-5.505285, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(-6.16129557, 8);
    expect(closed.filledOrders).toBe(2);
  });
});

describe('take profit: solo vale si lo tocan los dos recorridos', () => {
  it('con un take profit a la vista de los dos recorridos sale por take profit con el menor neto, calculado a mano', () => {
    // TP +3 (sin stop cercano). Vela 100 / 106 / 94 / 100.
    // O→H→L→C: sube a 106 (vende 105: caja 105, q = −1, comisión 0,105). Baja de 106 a 100 con q = −1: a 100 vale 105 − 100 − 0,105 = 4,895 ≥ 3.
    //   Cruce (q = −1): p = (3 − 104,895) ÷ (−1) = 101,895, entre 100 y 106. Compra: 101,895 × 1,001 = 101,996895.
    //   Comisiones 0,105 + 101,996895 × 0,002 = 0,30899379. Bruto 105 − 101,996895 = 3,003105. Neto 2,69411121.
    // O→L→H→C: baja a 94 y compra 95 (caja −95, q = 1, comisión 0,095). Sube de 94 a 100 con q = 1: a 100 vale −95 + 100 − 0,095 = 4,905 ≥ 3.
    //   Cruce (q = 1): p = 3 + 95,095 = 98,095. Venta: 98,095 × 0,999 = 97,996905. Comisiones 0,095 + 97,996905 × 0,002 = 0,29099381.
    //   Bruto −95 + 97,996905 = 2,996905. Neto 2,70591119. El menor es el de O→H→L→C.
    const closed = closedOf(fresh(-1000, 3), candle(100, 106, 94, 100));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBeCloseTo(101.996895, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.30899379, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(3.003105, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(2.69411121, 8);
    expect(closed.rMultiple).toBeCloseTo(2.69411121 / 1000, 9);
    expect(closed.closedAt).toBe(T0 + FIVE_MIN);
  });

  it('si solo el recorrido que sube primero toca el take profit, no sale y sigue el estado de menor patrimonio al cierre', () => {
    // TP +8. Vela 100 / 106 / 94 / 103.
    // O→H→L→C: ... compra 100 y 95, sube a 103 y vende 100 (q = 0, caja 10, comisiones 0,4): 9,6 ≥ 8 ⇒ toca el TP.
    // O→L→H→C: baja (compra 95), sube a 106 (vende 100 y 105: caja 110, q = −1, comisiones 0,3), baja a 103: 110 − 103 − 0,3 = 6,7 < 8. No lo toca.
    // No sale. Sigue el de menor patrimonio al cierre: el de 6,7 (tres llenados, un ciclo, posición −1).
    const next = openOf(fresh(-1000, 8), candle(100, 106, 94, 103));
    expect(next.fills).toBe(3);
    expect(next.empty).toBe(3);
    expect(next.cash).toBe(110);
    expect(next.feesUsdt).toBeCloseTo(0.3, 12);
    expect(next.cycles).toBe(1);
    expect(markHourlyGrid(next, 103)).toBeCloseTo(6.7, 12);
  });

  it('si solo el recorrido que baja primero toca el take profit, no sale y sigue el estado de menor patrimonio al cierre', () => {
    // TP +8. Vela 100 / 106 / 94 / 97.
    // O→H→L→C: vende 105, compra 100 y 95 (caja −90, q = 1, comisiones 0,3), sube a 97 sin cruzar el 100: −90 + 97 − 0,3 = 6,7 < 8.
    // O→L→H→C: compra 95, sube a 106 (vende 100 y 105: caja 110, q = −1), baja a 97 y compra 100 (q = 0, caja 10, comisiones 0,4): 9,6 ≥ 8 ⇒ TP.
    // Solo uno lo toca: no sale; sigue el de menor patrimonio, el de 6,7 (q = +1).
    const next = openOf(fresh(-1000, 8), candle(100, 106, 94, 97));
    expect(next.empty).toBe(1);
    expect(next.cash).toBe(-90);
    expect(next.fills).toBe(3);
    expect(markHourlyGrid(next, 97)).toBeCloseTo(6.7, 12);
  });

  it('un pico interior del PnL dentro de un tramo sí dispara el take profit, aunque el extremo del tramo quede por debajo', () => {
    // Largo de 1 a 95, TP +4,8. Vela 99 / 106 / 99 / 106: un solo tramo de 99 a 106 que llena el 100 y el 105.
    // Si solo se mirara el extremo del tramo (vendió 100 y 105: caja 110, q = −1, comisiones 0,3): 110 − 106 − 0,3 = 3,7 < 4,8 y no saldría.
    // Pero en el sub-tramo 99→100 (q = 1) a 100 vale −95 + 100 − 0,095 = 4,905 ≥ 4,8 (a 99 vale 3,905: no empieza arriba).
    // Cruce (q = 1): p = 4,8 + 95,095 = 99,895. Venta: 99,895 × 0,999 = 99,795105.
    // Comisiones 0,095 + 99,795105 × 0,002 = 0,29459021. Bruto −95 + 99,795105 = 4,795105. Neto 4,50051479. Los dos recorridos cruzan igual.
    const closed = closedOf(longAt95(-1000, 4.8), candle(99, 106, 99, 106));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBeCloseTo(99.795105, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.29459021, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(4.795105, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(4.50051479, 8);
    expect(closed.filledOrders).toBe(1);
  });

  it('sale en el primer cruce con el inventario largo de antes del 100, no con el q = 0 de después (4,805)', () => {
    // Misma posición, TP +4,9 y la vela termina en 104,99: el tramo vende el 100 y queda q = 0 con PnL 4,805 < 4,9 (no alcanzaría).
    // El sub-tramo 99→100 (q = 1) llega a 4,905 ≥ 4,9: cruce p = 4,9 + 95,095 = 99,995. Venta: 99,995 × 0,999 = 99,895005.
    // Comisiones 0,095 + 99,895005 × 0,002 = 0,29479001. Bruto −95 + 99,895005 = 4,895005. Neto 4,60021499.
    const closed = closedOf(longAt95(-1000, 4.9), candle(99, 104.99, 99, 104.99));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBeCloseTo(99.895005, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.29479001, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(4.60021499, 8);
    expect(closed.filledOrders).toBe(1);
  });
});

describe('stop y take profit en la misma vela', () => {
  it('un recorrido llega al take profit y el otro al stop: sale por stop', () => {
    // Largo de 1 a 95, TP +4, stop −3. Vela 99 / 104 / 91 / 91.
    // O→H→L→C: sube a 104: vende 100 (q = 0): 5 − 0,195 = 4,805 ≥ 4 ⇒ TP. Baja a 91: compra 95 (q = 1, caja −90, comisiones 0,29): 0,71. No toca el stop.
    // O→L→H→C: baja a 91 sin cruzar el 90: −95 + 91 − 0,095 = −4,095 ≤ −3 ⇒ stop. Cruce p = −3 + 95,095 = 92,095. Venta: 92,002905.
    //   Comisiones 0,095 + 92,002905 × 0,002 = 0,27900581. Bruto −2,997095. Neto −3,27610081.
    const closed = closedOf(longAt95(-3, 4), candle(99, 104, 91, 91));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(92.002905, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(-3.27610081, 8);
  });

  it('un recorrido que toca el take profit y después el stop cuenta como stop, con la salida de menor neto', () => {
    // Largo de 1 a 95, TP +4, stop −3. Vela 99 / 104 / 85 / 85 (abre en 99: PnL 3,905 < 4, no hay TP en la apertura).
    // O→H→L→C: sube a 104: en 99→100 (q = 1) a 100 vale 4,905 ≥ 4 ⇒ TP (cruce 99,095). Vende 100 (q = 0). Baja a 85: compra 95 (q = 1) y 90 (caja −180, q = 2,
    //   comisiones 0,38). En 90→85 a 85 vale −10,38 ≤ −3 ⇒ stop. Cruce (q = 2): p = (−3 + 180,38) ÷ 2 = 88,69. Venta: 88,69 × 0,999 = 88,60131.
    //   Comisiones 0,38 + 88,60131 × 2 × 0,002 = 0,73440524. Bruto −180 + 177,20262 = −2,79738. Neto −3,53178524. Con cuatro llenados.
    // O→L→H→C: baja a 85. En 99→90 (q = 1) a 90 vale −5,095 ≤ −3 ⇒ stop. Cruce p = −3 + 95,095 = 92,095. Venta 92,002905. Neto −3,27610081.
    // El menor es el de O→H→L→C.
    const closed = closedOf(longAt95(-3, 4), candle(99, 104, 85, 85));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitReason).not.toBe('take_profit');
    expect(closed.exitPrice).toBeCloseTo(88.60131, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.73440524, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(-2.79738, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(-3.53178524, 8);
    expect(closed.filledOrders).toBe(4);
  });
});

describe('vela sin salida', () => {
  it('una vela adentro de los umbrales deja la posición abierta con el estado del recorrido de menor patrimonio', () => {
    // Vela 100 / 102 / 98 / 100 sin cruzar ningún nivel: no cambia nada.
    const base = fresh(-8, 6);
    const next = openOf(base, candle(100, 102, 98, 100));
    expect(next.fills).toBe(0);
    expect(next.cash).toBe(0);
    expect(next.empty).toBe(base.empty);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Corto de 1 vendido a 105 (caja 105, comisión 0,105) con ese stop y take profit.
function shortAt105(stop: number, takeProfit: number): HourlyGridPosition {
  return { ...fresh(stop, takeProfit), empty: 3, cash: 105, feesUsdt: 0.105, fills: 1 };
}

describe('stop y take profit con un llenado dentro del tramo: el cruce usa el inventario de cada sub-tramo', () => {
  it('bajando con inventario largo: el stop se cruza recién después de llenar el 90, y sale con las dos unidades', () => {
    // Largo de 1 a 95, stop −5,15. Vela 100 / 100 / 89,99 / 89,99. En 100→90 (q = 1) a 90 vale −95 + 90 − 0,095 = −5,095 > −5,15: no cruza.
    // Llena el 90 (caja −185, q = 2, comisiones 0,185). En 90→89,99 ya al empezar vale −185 + 180 − 0,185 = −5,185 ≤ −5,15: sale en 90 (la comisión del llenado).
    // Venta: 90 × 0,999 = 89,91. Comisiones 0,185 + 89,91 × 2 × 0,002 = 0,54464. Bruto −185 + 179,82 = −5,18. Neto −5,72464.
    const closed = closedOf(longAt95(-5.15, 1000), candle(100, 100, 89.99, 89.99));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(89.91, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.54464, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(-5.18, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(-5.72464, 8);
    expect(closed.filledOrders).toBe(2);
  });

  it('subiendo con inventario corto: el stop se cruza recién después de llenar el 110, y sale con las dos unidades', () => {
    // Corto de 1 a 105, stop −5,15. Vela 100 / 110,01 / 100 / 110,01. En 100→110 (q = −1) a 110 vale 105 − 110 − 0,105 = −5,105 > −5,15: no cruza.
    // Llena el 110 (caja 215, q = −2, comisiones 0,215). Al empezar 110→110,01 vale 215 − 220 − 0,215 = −5,215 ≤ −5,15: sale en 110.
    // Compra: 110 × 1,001 = 110,11. Comisiones 0,215 + 110,11 × 2 × 0,002 = 0,65544. Bruto 215 − 220,22 = −5,22. Neto −5,87544.
    const closed = closedOf(shortAt105(-5.15, 1000), candle(100, 110.01, 100, 110.01));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(110.11, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.65544, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(-5.22, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(-5.87544, 8);
    expect(closed.filledOrders).toBe(2);
  });

  it('bajando con inventario 0 al empezar: el cruce es con el largo que deja el llenado del 95, no con el del final del tramo', () => {
    // Stop −3. Vela 100 / 100 / 89 / 89. Llena el 95 (caja −95, q = 1, comisión 0,095). En 95→90: cruce (q = 1) p = −3 + 95,095 = 92,095 (antes de llenar el 90).
    // Venta: 92,095 × 0,999 = 92,002905. Comisiones 0,095 + 92,002905 × 0,002 = 0,27900581. Bruto −95 + 92,002905 = −2,997095. Neto −3,27610081.
    const closed = closedOf(fresh(-3, 100), candle(100, 100, 89, 89));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(92.002905, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.27900581, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(-2.997095, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(-3.27610081, 8);
    expect(closed.filledOrders).toBe(1);
  });

  it('subiendo con inventario 0 al empezar: el cruce es con el corto que deja el llenado del 105', () => {
    // Stop −3. Vela 100 / 109 / 100 / 109. Llena el 105 (caja 105, q = −1, comisión 0,105). En 105→109: cruce (q = −1) p = (−3 − 104,895) ÷ (−1) = 107,895.
    // Compra: 107,895 × 1,001 = 108,002895. Comisiones 0,105 + 108,002895 × 0,002 = 0,32100579. Bruto 105 − 108,002895 = −3,002895. Neto −3,32390079.
    const closed = closedOf(fresh(-3, 100), candle(100, 109, 100, 109));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBeCloseTo(108.002895, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.32100579, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(-3.002895, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(-3.32390079, 8);
    expect(closed.filledOrders).toBe(1);
  });

  it('subiendo con inventario largo: el take profit se cruza antes de vender el 100, con la unidad larga', () => {
    // Largo de 1 a 95, TP +3. Vela 96 / 101 / 96 / 101 (abre en 96: vale 0,905). En 96→100 (q = 1) cruce p = 3 + 95,095 = 98,095. Venta: 97,996905.
    // Comisiones 0,095 + 97,996905 × 0,002 = 0,29099381. Bruto −95 + 97,996905 = 2,996905. Neto 2,70591119.
    const closed = closedOf(longAt95(-1000, 3), candle(96, 101, 96, 101));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBeCloseTo(97.996905, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.29099381, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(2.996905, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(2.70591119, 8);
    expect(closed.filledOrders).toBe(1);
  });

  it('bajando con inventario corto: el take profit se cruza antes de recomprar el 100, con la unidad corta', () => {
    // Corto de 1 a 105, TP +3. Vela 104 / 104 / 98 / 98 (abre en 104: vale 0,895). En 104→100 (q = −1) cruce p = (3 − 104,895) ÷ (−1) = 101,895.
    // Compra: 101,895 × 1,001 = 101,996895. Comisiones 0,105 + 101,996895 × 0,002 = 0,30899379. Bruto 105 − 101,996895 = 3,003105. Neto 2,69411121.
    const closed = closedOf(shortAt105(-1000, 3), candle(104, 104, 98, 98));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBeCloseTo(101.996895, 8);
    expect(closed.feesUsdt).toBeCloseTo(0.30899379, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(3.003105, 8);
    expect(closed.netPnlUsdt).toBeCloseTo(2.69411121, 8);
    expect(closed.filledOrders).toBe(1);
  });

  it('el take profit de un grid sin inventario ni llenados que ya lo tiene realizado sale en la apertura sin costo de salida (no hay nada que vender)', () => {
    // Caja 7, comisiones 0,5, q = 0: PnL 6,5 ≥ 6 ya al abrir: sale al precio de apertura, sin deslizamiento ni taker.
    const base: HourlyGridPosition = { ...fresh(-1000, 6), cash: 7, feesUsdt: 0.5, fills: 4, cycles: 2 };
    const closed = closedOf(base, candle(100, 106, 94, 100));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBe(100);
    expect(closed.netPnlUsdt).toBeCloseTo(6.5, 12);
  });
});

describe('sub-tramo que ya empieza en el umbral por la comisión maker del llenado', () => {
  it('el PnL del sub-tramo anterior no llegaba al stop, el del que sigue ya lo tiene al empezar: el cruce es el precio del llenado', () => {
    // Largo de 1 a 95, stop −5,15, baja hasta 89,99: antes del llenado del 90 vale −5,095; con la comisión de 0,09 del llenado, −5,185.
    // El precio de cruce es el del llenado (90), no un precio interpolado más abajo: la venta sale a 90 × 0,999.
    const closed = closedOf(longAt95(-5.15, 1000), candle(100, 100, 89.99, 89.99));
    expect(closed.exitPrice / 0.999).toBeCloseTo(90, 8);
    expect(closed.netPnlUsdt).toBeLessThan(-5.15);
  });

  it('con inventario 0 después del llenado el cruce es el precio de ese llenado y no paga salida', () => {
    // Corto de 1 a 105 con funding −12,8, stop −8. A 100 vale −7,905 (sigue). Llena la compra del 100 (q = 0, caja 5, comisiones 0,205): 5 − 0,205 − 12,8 = −8,005 ≤ −8.
    // Con q = 0 no hay qué recomprar: sale a 100 sin deslizamiento ni taker. Neto −8,005.
    const base = { ...shortAt105(-8, 1000), fundingUsdt: -12.8 };
    const closed = closedOf(base, candle(100, 100, 99, 99));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBe(100);
    expect(closed.feesUsdt).toBeCloseTo(0.205, 12);
    expect(closed.netPnlUsdt).toBeCloseTo(-8.005, 12);
  });
});

describe('los dos casos de QA: el take profit sale en el cruce, con el inventario del sub-tramo y pagando la salida', () => {
  const LEVELS = [60000, 60240, 60480, 60720, 60960] as const;

  function book(initialEmpty: number, empty: number, cash: number, feesUsdt = 0): HourlyGridPosition {
    return {
      strategy: 'grid1h',
      symbol: 'BTCUSDT',
      side: 'neutral',
      openedAt: T0 - FIVE_MIN,
      levels: LEVELS,
      quantityPerGrid: 0.001,
      initialEmpty,
      empty,
      cash,
      feesUsdt,
      fundingUsdt: 0,
      fills: 0,
      cycles: 0,
      lowerPrice: 60000,
      upperPrice: 60960,
      gridCapitalUsdt: 100,
      stopLossUsdt: -1.5,
      takeProfitUsdt: 3,
      riskUsdt: 1.5,
    };
  }

  const REAL: Costs = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 };
  const FREE: Costs = { makerFeeRate: 0, takerFeeRate: 0, slippageRate: 0 };

  it('caso 1: largo de 0,001 con caja 2,9 − 60,24, vela 60100 → 60500: take profit en 60340, vende a 60309,83 y paga taker', () => {
    // q = 0,001 × (2 − 1) = 0,001. Abre en 60100: −57,34 + 60,1 = 2,76 < 3 (no sale en la apertura). La vela sube a 60500 y el próximo llenado es la venta de 60480.
    // En 60100→60480 (q = 0,001) a 60480 vale −57,34 + 60,48 = 3,14 ≥ 3. Cruce: p = (3 + 57,34) ÷ 0,001 = 60340 (antes de vender el 60480, que dejaría q = 0).
    // Venta con deslizamiento: 60340 × 0,9995 = 60309,83. Bruto −57,34 + 0,001 × 60309,83 = 2,96983. Taker: 0,0005 × 0,001 × 60309,83 = 0,030154915.
    // Neto 2,96983 − 0,030154915 = 2,939675085. R = 2,939675085 ÷ 1,5 = 1,95978339.
    const position = book(2, 1, 2.9 - 60.24);
    const result = stepHourlyGrid(position, candle(60100, 60500, 60100, 60500), REAL);
    if (!('closed' in result)) throw new Error('se esperaba take profit');
    expect(result.closed.exitReason).toBe('take_profit');
    expect(result.closed.exitPrice).toBeCloseTo(60309.83, 6);
    expect(result.closed.grossPnlUsdt).toBeCloseTo(2.96983, 6);
    expect(result.closed.feesUsdt).toBeCloseTo(0.030154915, 8);
    expect(result.closed.netPnlUsdt).toBeCloseTo(2.939675085, 6);
    expect(result.closed.rMultiple).toBeCloseTo(1.95978339, 6);
    // El neto ya no supera el +3%: el error devolvía un bruto por encima de 3 sin costo de salida.
    expect(result.closed.netPnlUsdt).toBeLessThan(3);
  });

  it('caso 2: largo de 0,002 con caja 3 − 120,24, vela 60050 → 60300 sin costos: bruto 3,00 y salida en 60120', () => {
    // q = 0,001 × (2 − 0) = 0,002. Abre en 60050: −117,24 + 120,1 = 2,86 < 3. El próximo llenado es la venta de 60240 (60240 < 60300).
    // En 60050→60240 (q = 0,002) a 60240 vale −117,24 + 120,48 = 3,24 ≥ 3. Cruce: p = (3 + 117,24) ÷ 0,002 = 60120. Sin costos: bruto = neto = −117,24 + 0,002 × 60120 = 3,00.
    const result = stepHourlyGrid(book(2, 0, 3 - 120.24), candle(60050, 60300, 60050, 60300), FREE);
    if (!('closed' in result)) throw new Error('se esperaba take profit');
    expect(result.closed.exitReason).toBe('take_profit');
    expect(result.closed.exitPrice).toBeCloseTo(60120, 6);
    expect(result.closed.grossPnlUsdt).toBeCloseTo(3.0, 6);
    expect(result.closed.netPnlUsdt).toBeCloseTo(3.0, 6);
    expect(result.closed.feesUsdt).toBe(0);
    expect(result.closed.rMultiple).toBeCloseTo(2, 6);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('propiedad: ninguna salida cruza el umbral a favor, y toda salida con inventario paga deslizamiento y taker', () => {
  /** Generador determinista (mulberry32): mismos números en cada corrida. */
  function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const MAKER_ONLY: Costs = { makerFeeRate: COSTS.makerFeeRate, takerFeeRate: 0, slippageRate: 0 };
  const EPS = 1e-9;
  const stats = { take: 0, stop: 0, withInventory: 0, openingPast: 0, steps: 0 };
  const failures: string[] = [];

  function check(seedLabel: string, before: HourlyGridPosition, c: SimCandle, a: HourlyGridClosed, b: HourlyGridClosed): void {
    const { takeProfitUsdt: tp, stopLossUsdt: sl } = before;
    const openPnl = markHourlyGrid(before, c.open);
    const label = `${seedLabel} ${JSON.stringify({ c, before })}`;
    const fail = (why: string): void => void failures.push(`${why} :: ${label}`);
    if (a.exitReason !== b.exitReason) fail(`motivo distinto con y sin costos de salida: ${a.exitReason} vs ${b.exitReason}`);
    const openingPast = a.exitReason === 'take_profit' ? openPnl >= tp : openPnl <= sl;
    if (openingPast) stats.openingPast += 1;
    if (a.exitReason === 'take_profit') {
      stats.take += 1;
      if (b.netPnlUsdt < tp - EPS) fail(`take profit sin llegar al umbral (neto sin costo de salida ${b.netPnlUsdt} < ${tp})`);
      if (!openingPast) {
        if (a.netPnlUsdt > tp + EPS) fail(`take profit con neto ${a.netPnlUsdt} > umbral ${tp}`);
        if (a.grossPnlUsdt > tp + b.feesUsdt - b.fundingUsdt + EPS) fail(`take profit con bruto ${a.grossPnlUsdt} > umbral + comisiones maker`);
      }
    } else if (a.exitReason === 'stop') {
      stats.stop += 1;
      if (a.netPnlUsdt > sl + EPS) fail(`stop con neto ${a.netPnlUsdt} mejor que el umbral ${sl}`);
      if (b.netPnlUsdt > sl + EPS) fail(`stop sin costo de salida con neto ${b.netPnlUsdt} mejor que el umbral ${sl}`);
      if (openingPast && b.exitPrice !== c.open) fail('stop con la apertura ya pasada que no sale a la apertura');
    } else fail(`motivo inesperado ${a.exitReason}`);
    if (!openingPast && (b.exitPrice < c.low - EPS || b.exitPrice > c.high + EPS)) fail(`precio de cruce ${b.exitPrice} fuera de la vela`);
    // Inventario al salir: con deslizamiento el precio cambia por 1 ± s; sin él, la salida no tenía nada que vender o comprar.
    const ratio = a.exitPrice / b.exitPrice;
    if (Math.abs(ratio - 1) < 1e-12) {
      if (Math.abs(a.feesUsdt - b.feesUsdt) > EPS || Math.abs(a.netPnlUsdt - b.netPnlUsdt) > EPS) fail('sin deslizamiento pero con costo de salida distinto');
      return;
    }
    stats.withInventory += 1;
    const q = (a.grossPnlUsdt - b.grossPnlUsdt) / (a.exitPrice - b.exitPrice);
    const sold = q > 0;
    if (Math.abs(q - Math.round(q)) > 1e-6 || Math.round(q) === 0) fail(`inventario de salida ${q} que no es un múltiplo de la cantidad por grilla`);
    if (Math.abs(ratio - (sold ? 1 - COSTS.slippageRate : 1 + COSTS.slippageRate)) > 1e-12) fail(`deslizamiento mal aplicado (razón ${ratio}, inventario ${q})`);
    const taker = a.feesUsdt - b.feesUsdt;
    if (Math.abs(taker - Math.abs(q) * a.exitPrice * COSTS.takerFeeRate) > 1e-8) fail(`taker ${taker} distinto de |q| × precio × tasa`);
    if (!(a.netPnlUsdt < b.netPnlUsdt)) fail('con inventario la salida no cuesta nada');
  }

  it('con 400 libros y 40 velas al azar cada uno, ningún take profit sale por encima del umbral ni ningún stop por debajo de lo que dice, y la salida con inventario paga', () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const random = rng(seed);
      const stop = -(1 + Math.floor(random() * 80) / 10);
      const takeProfit = 1 + Math.floor(random() * 80) / 10;
      const open = 91 + random() * 18;
      const opened = openHourlyGrid(plan(stop, takeProfit), candle(open, open, open, open));
      if (opened.status !== 'open') throw new Error('se esperaba open');
      let position = opened.position;
      let price = open;
      for (let step = 0; step < 40; step += 1) {
        const close = Math.min(125, Math.max(75, price + (random() - 0.5) * 12));
        const c = candle(price, Math.max(price, close) + random() * 3, Math.min(price, close) - random() * 3, close);
        stats.steps += 1;
        const withCosts = stepHourlyGrid(position, c, COSTS);
        const makerOnly = stepHourlyGrid(position, c, MAKER_ONLY);
        if ('position' in withCosts) {
          // Los costos de salida no cambian el recorrido: sin salida, el estado es el mismo.
          if (!('position' in makerOnly) || JSON.stringify(makerOnly.position) !== JSON.stringify(withCosts.position)) failures.push(`seed ${seed} paso ${step}: los costos de salida cambiaron el recorrido`);
          position = withCosts.position;
          price = close;
          if (random() < 0.3) position = applyHourlyGridFunding(position, { rate: (random() - 0.5) * 0.02, markPrice: price });
          continue;
        }
        if (!('closed' in makerOnly)) {
          failures.push(`seed ${seed} paso ${step}: sale con costos y no sin ellos`);
          break;
        }
        check(`seed ${seed} paso ${step}`, position, c, withCosts.closed, makerOnly.closed);
        break;
      }
    }
    expect(failures.slice(0, 3)).toEqual([]);
    // La muestra tiene que ejercitar las dos salidas y las salidas con inventario; si no, la propiedad no prueba nada.
    expect(stats.take).toBeGreaterThan(20);
    expect(stats.stop).toBeGreaterThan(20);
    expect(stats.withInventory).toBeGreaterThan(40);
    expect(stats.steps).toBeGreaterThan(1000);
  });
});
