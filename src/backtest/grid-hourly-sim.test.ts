// Prueba el simulador del grid de 1h (`grid-hourly-sim.ts`, TB-44 parte 6) por su interfaz pública: apertura (cancela si la apertura no cae
// estrictamente dentro del rango; nivel vacío = el más cercano), llenados solo si se atraviesa el nivel, PnL con lo no realizado y el funding,
// salida en la apertura más allá del stop o del take profit (sin la mejora del salto), precio de cruce (largo, corto, q = 0), salidas con taker y
// deslizamiento, rMultiple, funding y ciclos. Todos los valores esperados están calculados a mano (comentados); no se simulan piezas internas.
import { describe, expect, it } from 'vitest';
import type { HourlyGridPlan } from '../strategies/grid-hourly/types.js';
import {
  applyHourlyGridFunding,
  closeHourlyGridAtClose,
  closeHourlyGridAtOpen,
  markHourlyGrid,
  openHourlyGrid,
  stepHourlyGrid,
  type HourlyGridClosed,
  type HourlyGridPosition,
} from './grid-hourly-sim.js';
import type { Costs, SimCandle } from './types.js';

/** Maker 0,1%, taker 0,2%, deslizamiento 0,1%: números redondos para calcular a mano. */
const COSTS: Costs = { makerFeeRate: 0.001, takerFeeRate: 0.002, slippageRate: 0.001 };
const TICK = 0.01;
const T0 = Date.UTC(2024, 0, 10, 8, 0, 0);
const FIVE_MIN = 300_000;
const LEVELS = [90, 95, 100, 105, 110] as const;

/** Vela de 5m con su `closeTime` (último milisegundo). */
function candle(open: number, high: number, low: number, close: number, openTime = T0): SimCandle {
  return { openTime, closeTime: openTime + FIVE_MIN - 1, open, high, low, close };
}

/** Plan mínimo: 4 grillas de 5 USDT, una unidad por grilla; stop −8 y take profit +6 salvo que se cambie. */
function plan(overrides: Partial<HourlyGridPlan> = {}): HourlyGridPlan {
  return {
    symbol: 'BTCUSDT',
    decidedAt: T0,
    lowerPrice: 90,
    upperPrice: 110,
    rangeWidthPct: 20 / 90,
    decisionClose: 100,
    grids: 4,
    levels: LEVELS,
    quantityPerGrid: 1,
    notional: 380,
    leverage: 4,
    gridCapitalUsdt: 100,
    riskUsdt: 8,
    stopLossUsdt: -8,
    takeProfitUsdt: 6,
    maxLossUsdt: 9,
    makerFeeRate: 0.001,
    hourly: { closedAt: T0, close: 100, adx: 15, emaFast: 100, emaSlow: 100, regime: 'grid', direction: 'ninguna' },
    rangeWindowHours: 24,
    ...overrides,
  };
}

/** Posición con un libro ya armado, sin pasar por `openHourlyGrid`. Por defecto: libro vacío abierto en el nivel 100. */
function position(overrides: Partial<HourlyGridPosition> = {}): HourlyGridPosition {
  return {
    strategy: 'grid1h',
    symbol: 'BTCUSDT',
    side: 'neutral',
    openedAt: T0 - FIVE_MIN,
    levels: LEVELS,
    quantityPerGrid: 1,
    initialEmpty: 2,
    empty: 2,
    cash: 0,
    feesUsdt: 0,
    fundingUsdt: 0,
    fills: 0,
    cycles: 0,
    lowerPrice: 90,
    upperPrice: 110,
    gridCapitalUsdt: 100,
    stopLossUsdt: -1000,
    takeProfitUsdt: 1000,
    riskUsdt: 8,
    ...overrides,
  };
}

/** Largo de 1 unidad comprada a 95 (el nivel 95 llenado): caja −95, comisión maker 0,095. */
const LONG_AT_95: Partial<HourlyGridPosition> = { empty: 1, cash: -95, feesUsdt: 0.095, fills: 1 };
/** Corto de 1 unidad vendido a 105: caja +105, comisión maker 0,105. */
const SHORT_AT_105: Partial<HourlyGridPosition> = { empty: 3, cash: 105, feesUsdt: 0.105, fills: 1 };

function stepped(pos: HourlyGridPosition, c: SimCandle, costs: Costs = COSTS): ReturnType<typeof stepHourlyGrid> {
  return stepHourlyGrid(pos, c, costs);
}

function expectOpen(result: ReturnType<typeof stepHourlyGrid>): HourlyGridPosition {
  if (!('position' in result)) throw new Error(`se esperaba posición abierta y salió ${result.closed.exitReason}`);
  return result.position;
}

function expectClosed(result: ReturnType<typeof stepHourlyGrid>): HourlyGridClosed {
  if (!('closed' in result)) throw new Error('se esperaba una salida y la posición sigue abierta');
  return result.closed;
}

describe('openHourlyGrid: apertura', () => {
  it('cancela con openOutOfRange si la apertura es igual al piso', () => {
    expect(openHourlyGrid(plan(), candle(90, 91, 89, 90))).toEqual({ status: 'cancelled', note: 'openOutOfRange' });
  });

  it('cancela con openOutOfRange si la apertura es igual al techo', () => {
    expect(openHourlyGrid(plan(), candle(110, 111, 109, 110))).toEqual({ status: 'cancelled', note: 'openOutOfRange' });
  });

  it.each([
    ['por debajo del piso', 89],
    ['por encima del techo', 111],
  ])('cancela si la apertura está %s', (_name, open) => {
    const result = openHourlyGrid(plan(), candle(open, open + 1, open - 1, open));
    expect(result).toEqual({ status: 'cancelled', note: 'openOutOfRange' });
  });

  it('abre si la apertura está un tick adentro del piso o del techo', () => {
    expect(openHourlyGrid(plan(), candle(90 + TICK, 91, 90, 90))).toMatchObject({ status: 'open' });
    expect(openHourlyGrid(plan(), candle(110 - TICK, 111, 109, 110))).toMatchObject({ status: 'open' });
  });

  it('deja vacío el nivel más cercano a la apertura y arranca con posición, caja y comisiones en 0', () => {
    const result = openHourlyGrid(plan(), candle(97, 98, 96, 97));
    if (result.status !== 'open') throw new Error('se esperaba open');
    // |95−97| = 2 < |100−97| = 3: el nivel de índice 1 (95).
    expect(result.position.initialEmpty).toBe(1);
    expect(result.position.empty).toBe(1);
    expect(result.position.cash).toBe(0);
    expect(result.position.feesUsdt).toBe(0);
    expect(result.position.fundingUsdt).toBe(0);
    expect(result.position.fills).toBe(0);
    expect(result.position.cycles).toBe(0);
  });

  it('copia del plan el rango, los niveles, la cantidad, el capital, el stop, el take profit y el 1R, y guarda la vela de apertura', () => {
    const openTime = T0 + 3 * FIVE_MIN;
    const result = openHourlyGrid(plan(), candle(100, 101, 99, 100, openTime));
    if (result.status !== 'open') throw new Error('se esperaba open');
    expect(result.position).toMatchObject({
      strategy: 'grid1h',
      symbol: 'BTCUSDT',
      side: 'neutral',
      openedAt: openTime,
      lowerPrice: 90,
      upperPrice: 110,
      levels: [90, 95, 100, 105, 110],
      quantityPerGrid: 1,
      gridCapitalUsdt: 100,
      stopLossUsdt: -8,
      takeProfitUsdt: 6,
      riskUsdt: 8,
    });
  });

  it('en un empate entre dos niveles elige el de abajo', () => {
    const result = openHourlyGrid(plan(), candle(102.5, 103, 102, 102.5));
    if (result.status !== 'open') throw new Error('se esperaba open');
    expect(result.position.initialEmpty).toBe(2);
  });

  it('no llena nada al abrir: la posición firmada es 0 aunque la vela cruce niveles', () => {
    const result = openHourlyGrid(plan(), candle(100, 109, 91, 100));
    if (result.status !== 'open') throw new Error('se esperaba open');
    expect(result.position.fills).toBe(0);
    expect(markHourlyGrid(result.position, 80)).toBe(0);
  });
});

describe('stepHourlyGrid: llenados solo si se atraviesa el nivel', () => {
  it('no compra si el mínimo toca justo el nivel (low = nivel)', () => {
    const next = expectOpen(stepped(position(), candle(100, 100, 95, 100)));
    expect(next.fills).toBe(0);
    expect(next.empty).toBe(2);
    expect(next.cash).toBe(0);
  });

  it('compra si el mínimo atraviesa el nivel (low = nivel − tick)', () => {
    const next = expectOpen(stepped(position(), candle(100, 100, 95 - TICK, 100)));
    expect(next.fills).toBe(1);
    expect(next.empty).toBe(1);
    // Compra de 1 a 95: caja −95, comisión maker 95 × 0,001 = 0,095.
    expect(next.cash).toBe(-95);
    expect(next.feesUsdt).toBeCloseTo(0.095, 12);
  });

  it('no vende si el máximo toca justo el nivel (high = nivel)', () => {
    const next = expectOpen(stepped(position(), candle(100, 105, 100, 100)));
    expect(next.fills).toBe(0);
    expect(next.empty).toBe(2);
  });

  it('vende si el máximo atraviesa el nivel (high = nivel + tick)', () => {
    const next = expectOpen(stepped(position(), candle(100, 105 + TICK, 100, 105 + TICK)));
    expect(next.fills).toBe(1);
    expect(next.empty).toBe(3);
    expect(next.cash).toBe(105);
    expect(next.feesUsdt).toBeCloseTo(0.105, 12);
  });

  it('llena varios niveles de un mismo tramo, de a uno y con la comisión de cada uno', () => {
    // Baja de 100 a 89: compra 95 y 90 (dos niveles). El cierre en 89 deja la posición larga de 2.
    const next = expectOpen(stepped(position(), candle(100, 100, 89, 89)));
    expect(next.fills).toBe(2);
    expect(next.empty).toBe(0);
    expect(next.cash).toBe(-185);
    expect(next.feesUsdt).toBeCloseTo(0.185, 12);
  });

  it('con el nivel vacío en el piso no hay compras por más que el precio caiga', () => {
    const base = position({ initialEmpty: 0, empty: 0 });
    const next = expectOpen(stepped(base, candle(92, 92, 1, 1)));
    expect(next.fills).toBe(0);
    expect(next.cash).toBe(0);
  });

  it('con el nivel vacío en el techo no hay ventas por más que el precio suba', () => {
    const base = position({ initialEmpty: 4, empty: 4 });
    const next = expectOpen(stepped(base, candle(108, 500, 108, 108)));
    expect(next.fills).toBe(0);
    expect(next.cash).toBe(0);
  });

  it('no modifica la posición que recibió', () => {
    const base = position();
    const copy = structuredClone(base);
    stepped(base, candle(100, 106, 94, 100));
    expect(base).toEqual(copy);
  });
});

describe('stepHourlyGrid: ciclos', () => {
  it('una vela que sube, baja y sube cuenta 1 ciclo y 3 llenados', () => {
    // Maker alto (5%) para que el recorrido sube→baja→sube (O→H→L→C) sea el de menor patrimonio al cierre y quede como estado:
    // sube a 106: vende 105; baja a 99: compra 100 (cierra el ciclo); sube a 106: vende 105 otra vez. Tres llenados, un ciclo.
    // Caja 105 − 100 + 105 = 110, posición −1, comisiones 0,05 × (105 + 100 + 105) = 15,5. A 106: 110 − 106 − 15,5 = −11,5.
    // El otro recorrido (baja, sube) solo vende una vez: 105 − 106 − 5,25 = −6,25. Gana el de −11,5.
    const heavy: Costs = { makerFeeRate: 0.05, takerFeeRate: 0.002, slippageRate: 0.001 };
    const next = expectOpen(stepped(position(), candle(100, 106, 99, 106), heavy));
    expect(next.fills).toBe(3);
    expect(next.cycles).toBe(1);
    expect(next.empty).toBe(3);
    expect(next.cash).toBe(110);
    expect(next.feesUsdt).toBeCloseTo(15.5, 9);
    expect(markHourlyGrid(next, 106)).toBeCloseTo(-11.5, 9);
  });

  it('un nivel vacío que se cruza y se descruza en la vela completa un ciclo', () => {
    // Largo de 1 comprado a 95: la vela sube a 101 (vende a 100: ciclo cerrado) y vuelve a 99.
    const next = expectOpen(stepped(position(LONG_AT_95), candle(100, 101, 99, 99)));
    expect(next.cycles).toBe(1);
  });
});

describe('markHourlyGrid y applyHourlyGridFunding: PnL con lo no realizado y el funding', () => {
  it('un grid recién abierto vale 0 a cualquier precio', () => {
    expect(markHourlyGrid(position(), 100)).toBe(0);
    expect(markHourlyGrid(position(), 50)).toBe(0);
  });

  it('un largo vale la caja más la posición a mercado menos las comisiones', () => {
    // −95 + 100 − 0,095 = 4,905.
    expect(markHourlyGrid(position(LONG_AT_95), 100)).toBeCloseTo(4.905, 12);
    // −95 + 90 − 0,095 = −5,095.
    expect(markHourlyGrid(position(LONG_AT_95), 90)).toBeCloseTo(-5.095, 12);
  });

  it('un corto gana cuando el precio baja', () => {
    // 105 − 100 − 0,105 = 4,895.
    expect(markHourlyGrid(position(SHORT_AT_105), 100)).toBeCloseTo(4.895, 12);
    // 105 − 110 − 0,105 = −5,105.
    expect(markHourlyGrid(position(SHORT_AT_105), 110)).toBeCloseTo(-5.105, 12);
  });

  it('suma el funding ya cobrado o pagado', () => {
    const paid = position({ ...LONG_AT_95, fundingUsdt: -0.2 });
    expect(markHourlyGrid(paid, 100)).toBeCloseTo(4.705, 12);
    const charged = position({ ...SHORT_AT_105, fundingUsdt: 0.3 });
    expect(markHourlyGrid(charged, 100)).toBeCloseTo(5.195, 12);
  });

  it('no descuenta la comisión de salida (solo la que ya se pagó)', () => {
    const pnl = markHourlyGrid(position(LONG_AT_95), 100);
    const net = closeHourlyGridAtClose(position(LONG_AT_95), candle(100, 100, 100, 100), 'end_of_data', COSTS).netPnlUsdt;
    expect(net).toBeLessThan(pnl);
  });
});

describe('applyHourlyGridFunding', () => {
  it('con posición larga y tasa positiva paga', () => {
    // 1 × 100 × 0,0001 = 0,01 que se paga.
    const next = applyHourlyGridFunding(position(LONG_AT_95), { rate: 0.0001, markPrice: 100 });
    expect(next.fundingUsdt).toBeCloseTo(-0.01, 12);
  });

  it('con posición larga y tasa negativa cobra', () => {
    const next = applyHourlyGridFunding(position(LONG_AT_95), { rate: -0.0001, markPrice: 100 });
    expect(next.fundingUsdt).toBeCloseTo(0.01, 12);
  });

  it('con posición corta y tasa positiva cobra', () => {
    const next = applyHourlyGridFunding(position(SHORT_AT_105), { rate: 0.0001, markPrice: 100 });
    expect(next.fundingUsdt).toBeCloseTo(0.01, 12);
  });

  it('con posición firmada 0 no paga nada, ni siquiera un -0', () => {
    const next = applyHourlyGridFunding(position(), { rate: 0.0005, markPrice: 100 });
    expect(next.fundingUsdt).toBe(0);
  });

  it('con q = 0 después de llenar y desllenar tampoco paga', () => {
    // Compró a 95 y vendió a 100: vuelve al nivel inicial, q = 0.
    const flat = position({ empty: 2, cash: 5, feesUsdt: 0.195, fills: 2, cycles: 1 });
    expect(applyHourlyGridFunding(flat, { rate: 0.0005, markPrice: 100 }).fundingUsdt).toBe(0);
  });

  it('acumula los cobros y no modifica la posición original', () => {
    const base = position({ ...LONG_AT_95, fundingUsdt: -0.5 });
    const next = applyHourlyGridFunding(base, { rate: 0.0001, markPrice: 100 });
    expect(next.fundingUsdt).toBeCloseTo(-0.51, 12);
    expect(base.fundingUsdt).toBe(-0.5);
    expect(next).not.toBe(base);
  });

  it('entra en el PnL del grid y en el neto de la salida', () => {
    const next = applyHourlyGridFunding(position(LONG_AT_95), { rate: 0.0001, markPrice: 100 });
    // 4,905 − 0,01
    expect(markHourlyGrid(next, 100)).toBeCloseTo(4.895, 12);
    const closed = closeHourlyGridAtOpen(next, candle(100, 100, 100, 100), 'out_of_range', COSTS);
    expect(closed.fundingUsdt).toBeCloseTo(-0.01, 12);
  });
});

describe('stepHourlyGrid: apertura más allá del umbral', () => {
  it('sale por stop en la apertura si el PnL de apertura ya está en o debajo del stop, con deslizamiento y taker', () => {
    // Largo de 2 (compró 95 y 90): caja −185, comisión 0,185. Abre en 88: −185 + 176 − 0,185 = −9,185 ≤ −8.
    const base = position({ empty: 0, cash: -185, feesUsdt: 0.185, fills: 2, stopLossUsdt: -8, takeProfitUsdt: 6 });
    const closed = expectClosed(stepped(base, candle(88, 89, 87, 88)));
    expect(closed.exitReason).toBe('stop');
    // Venta a mercado de 2: 88 × (1 − 0,001) = 87,912.
    expect(closed.exitPrice).toBeCloseTo(87.912, 9);
    // Comisiones: 0,185 + 87,912 × 2 × 0,002 = 0,185 + 0,351648 = 0,536648.
    expect(closed.feesUsdt).toBeCloseTo(0.536648, 9);
    // Bruto: −185 + 2 × 87,912 = −9,176. Neto: −9,176 − 0,536648 = −9,712648.
    expect(closed.grossPnlUsdt).toBeCloseTo(-9.176, 9);
    expect(closed.netPnlUsdt).toBeCloseTo(-9.712648, 9);
    // rMultiple = neto ÷ 8.
    expect(closed.rMultiple).toBeCloseTo(-1.214081, 6);
    expect(closed.closedAt).toBe(T0 + FIVE_MIN);
    expect(closed.filledOrders).toBe(2);
    expect(closed.totalOrders).toBe(4);
  });

  it('no sale por stop en la apertura si el PnL de apertura está apenas arriba del stop', () => {
    // A 88,7: −185 + 177,4 − 0,185 = −7,785 > −8.
    const base = position({ empty: 0, cash: -185, feesUsdt: 0.185, fills: 2, stopLossUsdt: -8, takeProfitUsdt: 1000 });
    expect('position' in stepped(base, candle(88.7, 88.7, 88.7, 88.7))).toBe(true);
  });

  it('sale por take profit al precio en que el PnL llega a +6, sin la mejora del salto de apertura', () => {
    // Largo de 1 a 95: PnL(p) = −95 + p − 0,095 = 6 ⇒ p = 101,095. La vela abre en 105 (salto), pero se sale en 101,095.
    const base = position({ ...LONG_AT_95, stopLossUsdt: -8, takeProfitUsdt: 6 });
    const closed = expectClosed(stepped(base, candle(105, 106, 104, 105)));
    expect(closed.exitReason).toBe('take_profit');
    // Venta con deslizamiento: 101,095 × 0,999 = 100,993905 (no 104,895).
    expect(closed.exitPrice).toBeCloseTo(100.993905, 9);
    // Comisiones: 0,095 + 100,993905 × 0,002 = 0,29698781. Bruto: −95 + 100,993905 = 5,993905. Neto = 5,69691719.
    expect(closed.feesUsdt).toBeCloseTo(0.29698781, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(5.993905, 9);
    expect(closed.netPnlUsdt).toBeCloseTo(5.69691719, 8);
    expect(closed.rMultiple).toBeCloseTo(5.69691719 / 8, 8);
    expect(closed.closedAt).toBe(T0 + FIVE_MIN);
  });

  it('con q = 0 y el PnL realizado ya en el take profit, sale en la apertura sin deslizamiento ni taker', () => {
    // Caja 7, comisiones 0,5, q = 0: PnL = 6,5 ≥ 6. Sin inventario no hay precio de cruce: sale al precio de apertura.
    const base = position({ empty: 2, cash: 7, feesUsdt: 0.5, fills: 4, cycles: 2, stopLossUsdt: -8, takeProfitUsdt: 6 });
    const closed = expectClosed(stepped(base, candle(105, 106, 104, 105)));
    expect(closed.exitReason).toBe('take_profit');
    expect(closed.exitPrice).toBe(105);
    expect(closed.feesUsdt).toBeCloseTo(0.5, 12);
    expect(closed.netPnlUsdt).toBeCloseTo(6.5, 12);
    expect(closed.cycles).toBe(2);
  });

  it('con q = 0 y el PnL realizado en o debajo del stop, sale por stop en la apertura sin deslizamiento', () => {
    // Caja 3, comisiones 0,5, funding −10,6: PnL = −8,1 ≤ −8 con q = 0.
    const base = position({ cash: 3, feesUsdt: 0.5, fundingUsdt: -10.6, stopLossUsdt: -8, takeProfitUsdt: 6 });
    const closed = expectClosed(stepped(base, candle(100, 101, 99, 100)));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBe(100);
    expect(closed.netPnlUsdt).toBeCloseTo(-8.1, 12);
    expect(closed.fundingUsdt).toBeCloseTo(-10.6, 12);
  });
});

describe('stepHourlyGrid: precio de cruce de cada umbral', () => {
  it('largo: el stop sale al precio en que el PnL vale el stop (no al mínimo de la vela) y con deslizamiento en contra', () => {
    // Largo de 1 a 95, stop −3: −95 + p − 0,095 = −3 ⇒ p = 92,095. Baja hasta 91 (sin llegar al nivel 90).
    const base = position({ ...LONG_AT_95, stopLossUsdt: -3 });
    const closed = expectClosed(stepped(base, candle(100, 100, 91, 91)));
    expect(closed.exitReason).toBe('stop');
    // Venta: 92,095 × 0,999 = 92,002905.
    expect(closed.exitPrice).toBeCloseTo(92.002905, 9);
    // Comisiones 0,095 + 92,002905 × 0,002 = 0,27900581. Bruto −95 + 92,002905 = −2,997095. Neto −3,27610081.
    expect(closed.feesUsdt).toBeCloseTo(0.27900581, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(-2.997095, 9);
    expect(closed.netPnlUsdt).toBeCloseTo(-3.27610081, 8);
    expect(closed.closedAt).toBe(T0 + FIVE_MIN);
  });

  it('corto: el stop sale al precio de cruce con deslizamiento hacia arriba (la compra paga más)', () => {
    // Corto de 1 a 105, stop −3: 105 − p − 0,105 = −3 ⇒ p = 107,895. Sube hasta 109 (sin llegar al nivel 110).
    const base = position({ ...SHORT_AT_105, stopLossUsdt: -3 });
    const closed = expectClosed(stepped(base, candle(100, 109, 100, 109)));
    expect(closed.exitReason).toBe('stop');
    // Compra: 107,895 × 1,001 = 108,002895.
    expect(closed.exitPrice).toBeCloseTo(108.002895, 9);
    // Comisiones 0,105 + 108,002895 × 0,002 = 0,32100579. Bruto 105 − 108,002895 = −3,002895. Neto −3,32390079.
    expect(closed.feesUsdt).toBeCloseTo(0.32100579, 8);
    expect(closed.grossPnlUsdt).toBeCloseTo(-3.002895, 9);
    expect(closed.netPnlUsdt).toBeCloseTo(-3.32390079, 8);
  });

  it('el precio de cruce queda dentro del rango de la vela (mínimo y máximo)', () => {
    const base = position({ ...LONG_AT_95, stopLossUsdt: -3 });
    const closed = expectClosed(stepped(base, candle(100, 100, 91, 91)));
    // El precio sin deslizamiento (92,095) está entre 91 y 100.
    expect(closed.exitPrice / 0.999).toBeGreaterThanOrEqual(91);
    expect(closed.exitPrice / 0.999).toBeLessThanOrEqual(100);
  });

  it('con q = 0 en el sub-tramo (el PnL no depende del precio) sale en el cruce, que es el precio del llenado, sin nada que comprar: sin deslizamiento ni taker', () => {
    // Corto de 1 a 105 con funding −12,8. A 100 (apertura): 105 − 100 − 0,105 − 12,8 = −7,905 > −8: sigue.
    // Recompra el 100 (q = 0, caja 5, comisiones 0,205): PnL = 5 − 0,205 − 12,8 = −8,005 ≤ −8 ⇒ el sub-tramo 100→99 ya empieza en el stop: sale en 100.
    // Con q = 0 no hay inventario para pagar salida: el precio es el del cruce (100), no el extremo del tramo (99).
    const base = position({ ...SHORT_AT_105, fundingUsdt: -12.8, stopLossUsdt: -8 });
    const closed = expectClosed(stepped(base, candle(100, 100, 99, 99)));
    expect(closed.exitReason).toBe('stop');
    expect(closed.exitPrice).toBe(100);
    expect(closed.feesUsdt).toBeCloseTo(0.205, 12);
    expect(closed.grossPnlUsdt).toBeCloseTo(5, 12);
    expect(closed.netPnlUsdt).toBeCloseTo(-8.005, 12);
    expect(closed.cycles).toBe(1);
  });

  it('un stop por la comisión de un llenado nuevo se detecta con el inventario después del llenado', () => {
    // Largo de 1 a 95. Con stop −5,15 el PnL a 100 es 4,905 (sigue); al cruzar el 90 compra una segunda unidad
    // (caja −185, comisiones 0,185) y a 89,99 vale −185 + 2 × 89,99 − 0,185 = −5,205 ≤ −5,15.
    const base = position({ ...LONG_AT_95, stopLossUsdt: -5.15 });
    const closed = expectClosed(stepped(base, candle(100, 100, 89.99, 89.99)));
    expect(closed.exitReason).toBe('stop');
    expect(closed.filledOrders).toBe(2);
  });
});

describe('closeHourlyGridAtOpen y closeHourlyGridAtClose: salida a mercado', () => {
  it('al abrir, un largo vende al precio de apertura con deslizamiento y taker, y closedAt = openTime', () => {
    const c = candle(100, 101, 99, 100);
    const closed = closeHourlyGridAtOpen(position(LONG_AT_95), c, 'out_of_range', COSTS);
    expect(closed.exitReason).toBe('out_of_range');
    expect(closed.closedAt).toBe(c.openTime);
    // Venta: 100 × 0,999 = 99,9. Comisiones 0,095 + 99,9 × 0,002 = 0,2948. Bruto −95 + 99,9 = 4,9. Neto 4,6052.
    expect(closed.exitPrice).toBeCloseTo(99.9, 9);
    expect(closed.feesUsdt).toBeCloseTo(0.2948, 9);
    expect(closed.grossPnlUsdt).toBeCloseTo(4.9, 9);
    expect(closed.netPnlUsdt).toBeCloseTo(4.6052, 9);
    expect(closed.rMultiple).toBeCloseTo(4.6052 / 8, 9);
  });

  it('al cierre, un corto compra al precio de cierre con deslizamiento y taker, y closedAt = closeTime + 1', () => {
    const c = candle(100, 101, 99, 100);
    const closed = closeHourlyGridAtClose(position(SHORT_AT_105), c, 'end_of_data', COSTS);
    expect(closed.exitReason).toBe('end_of_data');
    expect(closed.closedAt).toBe(c.closeTime + 1);
    // Compra: 100 × 1,001 = 100,1. Comisiones 0,105 + 100,1 × 0,002 = 0,3052. Bruto 105 − 100,1 = 4,9. Neto 4,5948.
    expect(closed.exitPrice).toBeCloseTo(100.1, 9);
    expect(closed.feesUsdt).toBeCloseTo(0.3052, 9);
    expect(closed.grossPnlUsdt).toBeCloseTo(4.9, 9);
    expect(closed.netPnlUsdt).toBeCloseTo(4.5948, 9);
  });

  it('con q = 0 no hay deslizamiento ni taker: el neto es la caja menos las comisiones del libro', () => {
    const flat = position({ cash: 4, feesUsdt: 0.3, fills: 2, cycles: 1 });
    const closed = closeHourlyGridAtClose(flat, candle(100, 101, 99, 100.5), 'end_of_data', COSTS);
    expect(closed.exitPrice).toBe(100.5);
    expect(closed.feesUsdt).toBeCloseTo(0.3, 12);
    expect(closed.netPnlUsdt).toBeCloseTo(3.7, 12);
    expect(closed.cycles).toBe(1);
    expect(closed.filledOrders).toBe(2);
  });

  it('con costos ×2 la salida paga el doble de deslizamiento y de taker', () => {
    const doubled: Costs = { makerFeeRate: 0.002, takerFeeRate: 0.004, slippageRate: 0.002 };
    const closed = closeHourlyGridAtOpen(position(LONG_AT_95), candle(100, 100, 100, 100), 'out_of_range', doubled);
    // Venta: 100 × 0,998 = 99,8. Comisiones 0,095 (ya pagada, no se reescala) + 99,8 × 0,004 = 0,4942.
    expect(closed.exitPrice).toBeCloseTo(99.8, 9);
    expect(closed.feesUsdt).toBeCloseTo(0.4942, 9);
  });

  it('suma el funding acumulado al neto', () => {
    const base = position({ ...LONG_AT_95, fundingUsdt: -0.4 });
    const closed = closeHourlyGridAtOpen(base, candle(100, 100, 100, 100), 'out_of_range', COSTS);
    expect(closed.fundingUsdt).toBeCloseTo(-0.4, 12);
    expect(closed.netPnlUsdt).toBeCloseTo(4.6052 - 0.4, 9);
  });

  it('no modifica la posición que recibió', () => {
    const base = position(LONG_AT_95);
    const copy = structuredClone(base);
    closeHourlyGridAtClose(base, candle(100, 100, 100, 100), 'end_of_data', COSTS);
    expect(base).toEqual(copy);
  });
});

describe('stepHourlyGrid: rMultiple de las salidas por la vela', () => {
  it('rMultiple es el neto dividido el riesgo de 1R de la posición', () => {
    const base = position({ ...LONG_AT_95, stopLossUsdt: -3, riskUsdt: 3 });
    const closed = expectClosed(stepped(base, candle(100, 100, 91, 91)));
    expect(closed.riskUsdt).toBe(3);
    expect(closed.rMultiple).toBeCloseTo(-3.27610081 / 3, 8);
  });
});
