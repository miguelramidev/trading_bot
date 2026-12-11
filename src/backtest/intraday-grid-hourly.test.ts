// Prueba el grid de 1h sobre el núcleo intradía (TB-44, parte 8): `runGridHourlyBacktest` desde su interfaz pública, con escenarios sintéticos de
// velas de 5m sin mecha armados a mano (oscilación entre 100 y 102: rango de 2%, 4 grillas de 0,5, cantidad 0,6, capital 100, stop -1,5 USDT,
// take profit +3 USDT). Cubre la decisión (ADX, ancho del rango con 24 y 48 velas, cierre en el borde), la apertura de 5m fuera del rango, cada
// salida (take profit, stop de un solo recorrido, fuera de rango por cierre de 15m y no por mecha, fin de datos), la reapertura en el mismo
// cierre de 1h, el funding (decisión 8: antes de las salidas), los huecos, el límite diario, el capital compuesto y un grid completo calculado a
// mano con todos los costos. Los valores esperados están escritos a mano en cada caso (la cuenta está en el comentario).
import { describe, expect, it } from 'vitest';
import type { Candle, FundingRateRow } from '../exchange/types.js';
import {
  GRID_T,
  HOUR_MS,
  M5_MS,
  T0,
  aggregate,
  anyAdxHourly,
  continued,
  exactCandles5mFromLegs,
  fundingAt,
  gridHead,
  gridScenarioData,
  gridSpec,
  handCandles5m,
  triangleCandles5m,
} from '../../tests/helpers/intraday-scenarios.js';
import type { RawIntradayData } from './intraday-data.js';
import { runGridHourlyBacktest, type GridHourlyRunResult, type GridHourlyTrade } from './intraday-grid-hourly.js';

type Bar4 = readonly [number, number, number, number];
type SpecOptions = Parameters<typeof gridSpec>[1];

const T = GRID_T;
const MIN = 60_000;
const H = HOUR_MS;

const flat = (price: number, count: number): Bar4[] => Array.from({ length: count }, () => [price, price, price, price] as const);
/** Baja de 101 a 100,4: con los niveles 100 / 100,5 / 101 / 101,5 / 102 compra a 100,5. */
const DIP: Bar4 = [101, 101, 100.4, 100.4];
/** Sube de 100,4 a 101,1: vende a 101 lo comprado a 100,5 (ganancia de 0,5 × 0,6 = 0,3 USDT menos 0,02418 de comisiones). */
const RISE: Bar4 = [100.4, 101.1, 100.4, 101.1];
/** Baja de 101,1 a 100,4 (compra a 100,5), para encadenar ciclos. */
const DIP_FROM_TOP: Bar4 = [101.1, 101.1, 100.4, 100.4];
/** `n` ciclos de compra a 100,5 y venta a 101 (2n velas), desde un precio de 101. */
function cycles(n: number): Bar4[] {
  return Array.from({ length: n }, (_, k): Bar4[] => [k === 0 ? DIP : DIP_FROM_TOP, RISE]).flat();
}

interface RunOptions {
  head?: Candle[];
  funding?: FundingRateRow[];
  spec?: SpecOptions;
  raw?: Partial<RawIntradayData>;
}

/** Corre el grid sobre la cabeza (por defecto, la oscilación de 99 h que termina en `GRID_T`) seguida de las velas escritas a mano. */
function run(bars: readonly Bar4[], options: RunOptions = {}): GridHourlyRunResult {
  const head = options.head ?? gridHead();
  const last = head[head.length - 1];
  const start = last === undefined ? T : last.openTime + M5_MS;
  const data = gridScenarioData(continued(head, handCandles5m(start, bars)), { funding: options.funding, raw: options.raw });
  return runGridHourlyBacktest(data, gridSpec(data, options.spec));
}

function tradeOf(result: GridHourlyRunResult, index: number): GridHourlyTrade {
  const found = result.trades[index];
  if (found === undefined) throw new Error(`el escenario no tiene el grid ${index}`);
  return found;
}

const stamp = (ms: number): string => new Date(ms).toISOString().slice(5, 16);

/** Funding de los escenarios cortos: la tasa que ve la decisión (0,01%) y, si se pasa, una fila en la franja `at`. */
const decisionRate = fundingAt(T - 3 * H, 0.0001, 100);

// ---------------------------------------------------------------------------------------------------------------------------------
describe('un grid completo calculado a mano con todos los costos (salida fuera de rango con inventario largo)', () => {
  // Decisión en T (03:00 UTC del 5 de enero): rango 100 a 102, ancho 2%, 4 grillas, niveles 100 / 100,5 / 101 / 101,5 / 102, cantidad 0,6.
  // Vela T abre en 101 (nivel 2 vacío) y baja a 100,4: compra a 100,5. T+5m: baja a 99,9 y compra a 100 (funding 0,01% sobre 100: la fila
  // de T+5m la paga la posición larga de 0,6). T+10m cierra en 99,5: el cierre de 15m (99,5) está bajo el piso 100: sale en la apertura
  // de T+15m (99,6) a mercado.
  const bars: Bar4[] = [DIP, [100.4, 100.4, 99.9, 99.9], [99.9, 99.9, 99.5, 99.5], [99.6, 99.7, 99.4, 99.6], ...flat(99.6, 2)];
  const funding = [decisionRate, fundingAt(T + M5_MS, 0.0001, 100)];
  const result = run(bars, { funding, spec: { to: T + 30 * MIN } });
  const grid = tradeOf(result, 0);

  it('abre en la vela de la decisión y cierra en la apertura de 5m siguiente al cierre de 15m fuera del piso', () => {
    expect(result.trades).toHaveLength(1);
    expect(grid.exitReason).toBe('out_of_range');
    expect(grid.decidedAt).toBe(T);
    expect(grid.openedAt).toBe(T);
    expect(grid.closedAt).toBe(T + 15 * MIN);
    expect(result.signals).toEqual([{ t: T, strategy: 'grid1h', symbol: 'BTCUSDT', outcome: 'taken' }]);
  });

  it('el neto sale de la caja, las comisiones maker de las dos compras, el funding y la salida taker con deslizamiento', () => {
    // Caja: -0,6 × 100,5 - 0,6 × 100 = -120,3. Comisión maker: 0,0002 × (60,3 + 60) = 0,02406.
    // Funding: -(0,6 × 100 × 0,0001) = -0,006. Salida: vende 1,2 a 99,6 × (1 - 0,0005) = 99,5502; taker 0,0005 × 1,2 × 99,5502 = 0,05973012.
    // Bruto = -120,3 + 1,2 × 99,5502 = -0,83976. Comisiones = 0,02406 + 0,05973012 = 0,08379012. Neto = -0,83976 - 0,08379012 - 0,006.
    expect(grid.exitPrice).toBeCloseTo(99.5502, 8);
    expect(grid.grossPnlUsdt).toBeCloseTo(-0.83976, 8);
    expect(grid.feesUsdt).toBeCloseTo(0.08379012, 8);
    expect(grid.fundingUsdt).toBeCloseTo(-0.006, 10);
    expect(grid.netPnlUsdt).toBeCloseTo(-0.92955012, 8);
  });

  it('1R es 1,5% del capital del grid y el resultado en R y en % sale del neto', () => {
    expect(grid.riskUsdt).toBeCloseTo(1.5, 10);
    expect(grid.gridCapitalUsdt).toBe(100);
    expect(grid.rMultiple).toBeCloseTo(-0.92955012 / 1.5, 8);
    expect(grid.resultPct).toBeCloseTo(-0.0092955012, 10);
  });

  it('el capital queda en 100 menos el neto, y el patrimonio al cierre de 15m incluye lo no realizado', () => {
    expect(grid.capitalAtOpen).toBe(100);
    expect(grid.capitalAfterUsdt).toBeCloseTo(99.07044988, 8);
    expect(result.finalCapital).toBeCloseTo(99.07044988, 8);
    // A las T+15m: caja -120,3 + 1,2 × 99,5 = -0,9 (la última vela de 5m cerró en 99,5), menos 0,02406 y 0,006: -0,93006.
    const atClose = result.equity.find((point) => point.t === T + 15 * MIN);
    expect(atClose?.equityUsdt).toBeCloseTo(100 - 0.93006, 8);
  });

  it('el contexto recoge el plan y lo que sabía la decisión', () => {
    const { context } = grid;
    expect(context.lowerPrice).toBe(100);
    expect(context.upperPrice).toBe(102);
    expect(context.rangeWidthPct).toBeCloseTo(0.02, 12);
    expect(context.grids).toBe(4);
    expect(context.levels).toEqual([100, 100.5, 101, 101.5, 102]);
    expect(context.quantityPerGrid).toBe(0.6);
    // Nocional: 0,6 × (100 + 100,5 + 101 + 101,5) = 241,8; 241,8 ÷ 100 = 2,418, hacia arriba: 3x.
    expect(context.notional).toBeCloseTo(241.8, 8);
    expect(context.leverage).toBe(3);
    expect(context.fills).toBe(2);
    expect(context.cycles).toBe(0);
    expect(context.durationMinutes).toBe(15);
    expect(context.fundingRateAtDecision).toBe(0.0001);
    expect(context.fundingUsdt).toBeCloseTo(-0.006, 10);
    // 03:00 UTC del 5 de enero de 2024 son las 00:00 en Asunción (UTC-3): fuera de la franja de 09 a 23.
    expect(context.asuncion).toEqual({ date: '2024-01-05', time: '00:00', hour: 0, weekday: 'viernes' });
    expect(context.inSchedule).toBe(false);
    // ATR de 1h: cada vela de 1h de la oscilación se mueve 1 (la mitad del rango); ATR ÷ cierre de la decisión (101).
    expect(context.atr1h).toBeCloseTo(1, 10);
    expect(context.atr1hPct).toBeCloseTo(1 / 101, 10);
    expect(context.dailyTrend).toBe('sin_datos');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('take profit', () => {
  it('sale por take profit en el cruce del PnL de +3 USDT, con la compra del ciclo 11 abierta, pagando la salida: neto 2,93946128', () => {
    // Cada ciclo: vende 0,6 a 101 lo comprado a 100,5 = 0,3, menos 0,0002 × 0,6 × (100,5 + 101) = 0,02418: 0,27582. 10 ciclos = 2,7582 (caja 3, comisiones 0,2418).
    // En la caída del ciclo 11 compra a 100,5 (caja 3 − 60,3 = −57,3, comisión 0,01206, q = 0,6). En la subida siguiente, de 100,4 a 101, el PnL a 101 es
    // −57,3 − 0,25386 + 60,6 = 3,04614 ≥ 3: el cruce llega antes de vender el 101. Cruce (q = 0,6): p = (3 + 57,3 + 0,25386) ÷ 0,6 = 100,9231.
    // Venta: 100,9231 × 0,9995 = 100,87263845. Bruto = −57,3 + 0,6 × 100,87263845 = 3,22358307. Comisiones = 0,2418 + 0,01206 + 0,0005 × 0,6 × 100,87263845 = 0,28412179.
    // Neto = 3,22358307 − 0,28412179 = 2,93946128: por debajo de +3, porque la salida paga deslizamiento y taker.
    const result = run([...cycles(11), ...flat(101.1, 2)], { funding: [decisionRate], spec: { to: T + 115 * MIN } });
    const grid = tradeOf(result, 0);
    expect(result.trades).toHaveLength(1);
    expect(grid.exitReason).toBe('take_profit');
    expect(grid.netPnlUsdt).toBeCloseTo(2.93946128, 8);
    expect(grid.grossPnlUsdt).toBeCloseTo(3.22358307, 8);
    expect(grid.feesUsdt).toBeCloseTo(0.28412179, 8);
    expect(grid.closedAt).toBe(T + 110 * MIN);
    expect(grid.exitPrice).toBeCloseTo(100.87263845, 8);
    expect(grid.rMultiple).toBeCloseTo(2.93946128 / 1.5, 8);
    expect(grid.context.fills).toBe(21);
    expect(grid.context.cycles).toBe(10);
  });

  it('con 10 ciclos todavía no sale: el grid sigue abierto hasta el fin de los datos', () => {
    const result = run([...cycles(10), ...flat(101.1, 2)], { funding: [decisionRate], spec: { to: T + 110 * MIN } });
    expect(tradeOf(result, 0).exitReason).toBe('end_of_data');
    expect(tradeOf(result, 0).netPnlUsdt).toBeCloseTo(2.7582, 8);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('stop que toca un solo recorrido de la vela', () => {
  // Velas con la misma caída o subida extrema: un recorrido (el que llega primero al extremo) pierde más porque todavía no cobró el ciclo.
  it('largo: la vela O→L→H→C llega a -1,5 USDT y la O→H→L→C no (ya cobró el ciclo): sale por stop al precio de cruce', () => {
    // Antes: compró a 100,5 (caja -60,3, comisión 0,01206). Vela [100,4, 101,1, 98,9, 100,0]:
    //  - bajo primero: compra a 100 (q = 1,2, caja -120,3, comisión 0,02406): PnL a 98,9 = -120,3 + 1,2 × 98,9 - 0,02406 = -1,64406 <= -1,5.
    //  - alto primero: vende a 101 (ciclo), compra a 100,5 y a 100: caja -120, comisión 0,04824: PnL a 98,9 = -1,36824 > -1,5: sin stop.
    // Cruce del primero: (-1,5 + 120,32406) ÷ 1,2 = 99,02005. Salida vendiendo: 99,02005 × 0,9995 = 98,970539975.
    const result = run([...flat(101, 9), DIP, [100.4, 101.1, 98.9, 100]], { funding: [decisionRate], spec: { to: T + 70 * MIN } });
    const grid = tradeOf(result, 0);
    expect(grid.exitReason).toBe('stop');
    expect(grid.closedAt).toBe(T + 11 * 5 * MIN);
    expect(grid.exitPrice).toBeCloseTo(98.970539975, 7);
    // Bruto = -120,3 + 1,2 × 98,970539975 = -1,53535203. Comisiones = 0,02406 + 0,0005 × 118,76464797 = 0,08344232. Neto = -1,61879435.
    expect(grid.grossPnlUsdt).toBeCloseTo(-1.53535203, 6);
    expect(grid.feesUsdt).toBeCloseTo(0.08344232, 6);
    expect(grid.netPnlUsdt).toBeCloseTo(-1.61879435, 6);
    expect(grid.rMultiple).toBeLessThan(-1);
  });

  it('corto: la vela O→H→L→C llega a -1,5 USDT y la O→L→H→C no: sale por stop comprando al precio de cruce', () => {
    // Antes: vendió a 101,5 (caja +60,9, comisión 0,01218). Vela [101,6, 103,1, 100,9, 102,0]:
    //  - alto primero: vende a 102 (q = -1,2, caja 122,1, comisión 0,02442): PnL a 103,1 = 122,1 - 1,2 × 103,1 - 0,02442 = -1,64442 <= -1,5.
    //  - bajo primero: recompra a 101 (ciclo), vende a 101,5 y a 102: caja 122,4: PnL a 103,1 = -1,36842 > -1,5: sin stop.
    // Cruce: (-1,5 - (122,1 - 0,02442)) ÷ -1,2 = 102,97965. Salida comprando: 102,97965 × 1,0005 = 103,031139825.
    const result = run([...flat(101, 9), [101, 101.6, 101, 101.6], [101.6, 103.1, 100.9, 102]], {
      funding: [decisionRate],
      spec: { to: T + 70 * MIN },
    });
    const grid = tradeOf(result, 0);
    expect(grid.exitReason).toBe('stop');
    expect(grid.closedAt).toBe(T + 11 * 5 * MIN);
    expect(grid.exitPrice).toBeCloseTo(103.031139825, 7);
    // Bruto = 122,1 - 1,2 × 103,031139825 = -1,53736779. Comisiones = 0,02442 + 0,0005 × 123,63736779 = 0,08623868. Neto = -1,62360647.
    expect(grid.grossPnlUsdt).toBeCloseTo(-1.53736779, 6);
    expect(grid.netPnlUsdt).toBeCloseTo(-1.62360647, 6);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('decisión en el cierre de 1h: régimen, ancho del rango y cierre', () => {
  /** Decisión única en el cierre del último paso de la cabeza: sin otra decisión después. */
  function decisionOnly(head: Candle[], spec: SpecOptions = {}): GridHourlyRunResult {
    const last = head[head.length - 1];
    if (last === undefined) throw new Error('cabeza vacía');
    const at = last.openTime + M5_MS;
    const data = gridScenarioData(continued(head, handCandles5m(at, [[last.close, last.close, last.close, last.close]])));
    return runGridHourlyBacktest(data, gridSpec(data, { ...spec, from: at - M5_MS, to: at + M5_MS }));
  }

  it('ADX bajo con rango válido abre un grid (control de los demás casos)', () => {
    const result = decisionOnly(gridHead());
    expect(result.signals.map((s) => s.outcome)).toEqual(['taken']);
    expect(result.noSetups).toEqual({});
    expect(result.trades).toHaveLength(1);
  });

  it('con ADX de 20 o más no hay grid aunque el rango y el cierre sean válidos: regime_not_grid', () => {
    // Subida recta de 100 a 110 en 99 h: el ADX de 1h es altísimo. El rango de las últimas 24 h (2,4% de ancho) sería válido.
    const trend = exactCandles5mFromLegs([{ candles: 99 * 12, to: 110 }], 100, T0);
    const result = decisionOnly(trend);
    expect(result.noSetups).toEqual({ regime_not_grid: 1 });
    expect(result.signals).toEqual([]);
    expect(result.trades).toEqual([]);
  });

  it.each([24, 48] as const)('con %i velas: un rango de 1,49% da range_width_out, de 1,5% pasa el ancho y se rechaza por pocas grillas', (rangeCandles) => {
    const grid = { rangeCandles };
    // 1,49%: fuera del ancho. Se cuenta como "sin setup", no como señal.
    const narrow = decisionOnly(gridHead(100, 101.49), { grid });
    expect(narrow.noSetups).toEqual({ range_width_out: 1 });
    expect(narrow.signals).toEqual([]);
    // 1,5% exacto: pasa el ancho y se descarta porque con 0,40% de separación entran 3 grillas (menos de 4): range_too_narrow.
    const edge = decisionOnly(gridHead(100, 101.5), { grid });
    expect(edge.noSetups).toEqual({});
    expect(edge.signals).toEqual([{ t: T, strategy: 'grid1h', symbol: 'BTCUSDT', outcome: 'strategy_rejected', code: 'grid1h:range_too_narrow' }]);
    expect(edge.trades).toEqual([]);
  });

  it.each([24, 48] as const)('con %i velas: un rango de 1,55% se rechaza por pocas grillas (entre 1,5% y ~1,63%) y uno de 1,7% abre', (rangeCandles) => {
    const grid = { rangeCandles };
    // 1,55%: 4 × 0,004 × 101,55 = 1,62 > 1,55: caben 3 grillas.
    const tooNarrow = decisionOnly(gridHead(100, 101.55), { grid });
    expect(tooNarrow.signals.map((s) => s.code)).toEqual(['grid1h:range_too_narrow']);
    // 1,7%: caben 4 (1,7 ÷ 0,40708 = 4,17), con separación de 0,425.
    const ok = decisionOnly(gridHead(100, 101.7), { grid });
    expect(ok.signals.map((s) => s.outcome)).toEqual(['taken']);
    expect(tradeOfOnly(ok).context.grids).toBe(4);
  });

  it.each([24, 48] as const)('con %i velas: un rango de 6% exacto pasa y uno de 6,01% da range_width_out', (rangeCandles) => {
    const grid = { rangeCandles };
    const edge = decisionOnly(gridHead(100, 106), { grid });
    expect(edge.noSetups).toEqual({});
    expect(edge.signals.map((s) => s.outcome)).toEqual(['taken']);
    // A 6% el apalancamiento pide bajar la cantidad de grillas (el nocional de 14 grillas daría 9x): queda en 8, de 5x.
    expect(tradeOfOnly(edge).context.leverage).toBeLessThanOrEqual(5);
    const wide = decisionOnly(gridHead(100, 106.01), { grid });
    expect(wide.noSetups).toEqual({ range_width_out: 1 });
    expect(wide.signals).toEqual([]);
  });

  it('el ancho se mide sobre las últimas 24 o 48 velas: un pico de hace 36 h solo cuenta con 48', () => {
    // Pico de 106,5 en la vela de 1h número 63 (36 h antes de T): con 24 velas no está en el rango (2%); con 48 sí (6,5%).
    const spike = (c: Candle): Candle => (c.openTime === T0 + 63 * H + 6 * M5_MS ? { ...c, high: 106.5 } : c);
    const head = gridHead().map(spike);
    expect(decisionOnly(head, { grid: { rangeCandles: 24 } }).signals.map((s) => s.outcome)).toEqual(['taken']);
    const wide = decisionOnly(head, { grid: { rangeCandles: 48 } });
    expect(wide.noSetups).toEqual({ range_width_out: 1 });
    expect(wide.signals).toEqual([]);
  });

  it('con el cierre de la decisión en el techo o en el piso no hay grid: close_outside_range', () => {
    // 98 h de oscilación: la última vela de 1h sube y cierra justo en el techo (102). 100 h: baja y cierra en el piso (100).
    const atTop = decisionOnly(triangleCandles5m(98, 100, 102));
    expect(atTop.noSetups).toEqual({ close_outside_range: 1 });
    expect(atTop.signals).toEqual([]);
    const atBottom = decisionOnly(triangleCandles5m(100, 100, 102));
    expect(atBottom.noSetups).toEqual({ close_outside_range: 1 });
    expect(atBottom.signals).toEqual([]);
  });

  it('un rango válido con el cierre apenas adentro (101,99 contra techo 102) sí abre', () => {
    // La última vela de 1h cierra en 101,99 con su máximo en 102: el rango sigue siendo [100, 102] y el cierre queda adentro.
    const base = gridHead();
    const head = [...base.slice(0, -1), { ...(base[base.length - 1] as Candle), close: 101.99, low: 101, high: 101.99 }];
    expect(decisionOnly(head).signals.map((s) => s.outcome)).toEqual(['taken']);
  });
});

/** El único grid de una corrida de decisión única. */
function tradeOfOnly(result: GridHourlyRunResult): GridHourlyTrade {
  expect(result.trades).toHaveLength(1);
  return tradeOf(result, 0);
}

// ---------------------------------------------------------------------------------------------------------------------------------
describe('apertura de la vela de 5m en el borde del rango o fuera de él', () => {
  const opening = (price: number): Bar4 => [price, price, price, price];

  it.each([
    ['en el techo (102)', 102],
    ['en el piso (100)', 100],
    ['sobre el techo (102,5)', 102.5],
    ['bajo el piso (99,5)', 99.5],
  ])('no abre si la apertura cae %s: suma openOutOfRange y no deja trades', (_name, price) => {
    const result = run([opening(price), ...flat(price, 3)], { funding: [decisionRate], spec: { hourly: anyAdxHourly } });
    expect(result.dataNotes.openOutOfRange).toBe(1);
    expect(result.trades).toEqual([]);
    expect(result.signals).toEqual([{ t: T, strategy: 'grid1h', symbol: 'BTCUSDT', outcome: 'taken' }]);
  });

  it.each([
    ['un tick bajo el techo (101,99)', 101.99],
    ['un tick sobre el piso (100,01)', 100.01],
  ])('abre si la apertura está %s', (_name, price) => {
    const result = run([opening(price), ...flat(price, 3)], { funding: [decisionRate], spec: { hourly: anyAdxHourly } });
    expect(result.dataNotes.openOutOfRange).toBe(0);
    expect(result.trades).toHaveLength(1);
  });

  it('la cancelación deja el lugar libre: la decisión de la hora siguiente abre', () => {
    // Primera vela abre en 102,5 (cancelada), baja a 101 y queda ahí; la decisión de T+1h ve el rango [100, 102,5] y abre en T+1h.
    const result = run([opening(102.5), [102.5, 102.5, 101, 101], ...flat(101, 10), ...flat(101, 3)], {
      funding: [decisionRate],
      spec: { hourly: anyAdxHourly },
    });
    expect(result.dataNotes.openOutOfRange).toBe(1);
    expect(result.signals.map((s) => [s.t, s.outcome])).toEqual([
      [T, 'taken'],
      [T + H, 'taken'],
    ]);
    expect(result.trades).toHaveLength(1);
    expect(tradeOf(result, 0).openedAt).toBe(T + H);
    expect(tradeOf(result, 0).context.upperPrice).toBe(102.5);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('salida fuera de rango: solo cuenta el cierre de la vela de 15m', () => {
  // Tres velas de 5m forman la primera vela de 15m (T a T+15m); la tercera lleva el precio al valor `close15` (pasando por el nivel que haga falta).
  // Después, tres velas de 5m en ese precio (la apertura de la primera es donde ejecuta la salida).
  const scenario = (high: number, low: number, close15: number): Bar4[] => [
    [101, 101, 101, 101],
    [101, 101, 101, 101],
    [101, Math.max(high, 101, close15), Math.min(low, 101, close15), close15],
    ...flat(close15, 4),
  ];
  const opts = { funding: [decisionRate], spec: { hourly: anyAdxHourly } };

  it('un cierre de 15m sobre el techo (102,01 contra 102) saca al grid en la apertura de 5m siguiente, con closedAt en esa apertura', () => {
    const result = run(scenario(102.01, 101, 102.01), opts);
    const grid = tradeOf(result, 0);
    expect(grid.exitReason).toBe('out_of_range');
    expect(grid.closedAt).toBe(T + 15 * MIN);
    // Cortos: vendió a 101,5 y 102 (0,6 cada uno). Recompra a mercado en 102,01 × 1,0005 = 102,061005.
    expect(grid.exitPrice).toBeCloseTo(102.061005, 8);
  });

  it('un cierre de 15m bajo el piso (99,99 contra 100) saca al grid; vende lo comprado con deslizamiento en contra', () => {
    const result = run(scenario(101, 99.99, 99.99), opts);
    const grid = tradeOf(result, 0);
    expect(grid.exitReason).toBe('out_of_range');
    expect(grid.closedAt).toBe(T + 15 * MIN);
    expect(grid.exitPrice).toBeCloseTo(99.99 * 0.9995, 8);
  });

  it.each([
    ['cierre justo en el techo (102)', 102],
    ['cierre justo en el piso (100)', 100],
  ])('un %s no saca al grid: sigue hasta el fin de los datos', (_name, close15) => {
    const result = run(scenario(close15, close15, close15), opts);
    expect(tradeOf(result, 0).exitReason).toBe('end_of_data');
  });

  it.each([
    ['máximo de 15m sobre el techo (102,3) con cierre adentro (101,6)', scenario(102.3, 101, 101.6)],
    ['mínimo de 15m bajo el piso (99,7) con cierre adentro (100,4)', scenario(101, 99.7, 100.4)],
  ])('una mecha no saca al grid: %s', (_name, bars) => {
    const result = run(bars, opts);
    expect(tradeOf(result, 0).exitReason).toBe('end_of_data');
    expect(result.trades).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('fin de datos', () => {
  it('el grid abierto se cierra al cierre de la última vela de 5m, a mercado con deslizamiento', () => {
    // Compra a 100,5 (q = 0,6) y el precio se queda en 100,4. Salida vendiendo a 100,4 × 0,9995 = 100,3498, con taker sobre 0,6 × 100,3498.
    // Bruto = -60,3 + 0,6 × 100,3498 = -0,09012. Comisiones = 0,01206 + 0,0005 × 60,20988 = 0,04216494. Neto = -0,13228494.
    const result = run([DIP, ...flat(100.4, 5)], { funding: [decisionRate] });
    const grid = tradeOf(result, 0);
    expect(grid.exitReason).toBe('end_of_data');
    expect(grid.closedAt).toBe(T + 6 * 5 * MIN);
    expect(grid.exitPrice).toBeCloseTo(100.3498, 8);
    expect(grid.grossPnlUsdt).toBeCloseTo(-0.09012, 8);
    expect(grid.netPnlUsdt).toBeCloseTo(-0.13228494, 8);
    expect(result.finalCapital).toBeCloseTo(100 - 0.13228494, 8);
  });

  it('una entrada decidida en la última decisión sin vela de 5m se descarta y se cuenta (no abre nada)', () => {
    const last = gridHead();
    const data = gridScenarioData(last, { funding: [decisionRate] });
    const result = runGridHourlyBacktest(data, gridSpec(data, { to: T }));
    expect(result.trades).toEqual([]);
    expect(result.dataNotes.entriesDropped).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('reapertura', () => {
  const tp = { grid: { takeProfitPct: 0.012 }, hourly: anyAdxHourly };

  it('tras un take profit en la última vela de 5m de la hora, el mismo cierre de 1h ya reabre', () => {
    // takeProfitPct 1,2% (TP = 1,2 USDT). Los costos estimados que mira `risk/` son 0,16926 de comisiones (0,0007 × 241,8) y 0,03663 de funding
    // (3 cobros × 0,0001 × 0,6 × (102 + 101,5)): 0,2059, bajo el 20% de 1,2 = 0,24, así que pasa cost_to_profit. Con 1% (TP = 1) no pasaría.
    // 4 ciclos = 1,10328 netos (caja 1,2, comisiones 0,09672): no llegan a 1,2. En la caída del 5.º ciclo compra a 100,5 (caja 1,2 − 60,3, comisión 0,01206) y en la
    // subida siguiente el PnL cruza 1,2 en p = (1,2 + 59,1 + 0,10878) ÷ 0,6 = 100,6813, antes de vender el 101. Venta: 100,6813 × 0,9995 = 100,63095935.
    // Bruto = −59,1 + 0,6 × 100,63095935 = 1,27857561. Comisiones = 0,09672 + 0,01206 + 0,0005 × 0,6 × 100,63095935 = 0,13896929. Neto = 1,13960632.
    // Los ciclos son las velas 2 a 11 de la hora: el take profit sale en la vela 11, que cierra justo en T+1h.
    const result = run([...flat(101, 2), ...cycles(5), ...flat(101.1, 3)], { funding: [decisionRate], spec: tp });
    const first = tradeOf(result, 0);
    expect(first.exitReason).toBe('take_profit');
    expect(first.closedAt).toBe(T + H);
    const second = tradeOf(result, 1);
    expect(second.decidedAt).toBe(T + H);
    expect(second.openedAt).toBe(T + H);
    // El segundo grid usa el capital que dejó el primero: 100 + 1,13960632.
    expect(first.netPnlUsdt).toBeCloseTo(1.13960632, 8);
    expect(second.capitalAtOpen).toBeCloseTo(101.13960632, 8);
    expect(result.signals.filter((s) => s.code === 'risk:max_open_bots')).toEqual([]);
  });

  it('tras un stop en la última vela de 5m de la hora, el mismo cierre de 1h ya reabre', () => {
    const result = run([...flat(101, 10), DIP, [100.4, 101.1, 98.9, 100], ...flat(100, 3)], { funding: [decisionRate], spec: { hourly: anyAdxHourly } });
    const first = tradeOf(result, 0);
    expect(first.exitReason).toBe('stop');
    expect(first.closedAt).toBe(T + H);
    expect(tradeOf(result, 1).openedAt).toBe(T + H);
    expect(result.signals.filter((s) => s.code === 'risk:max_open_bots')).toEqual([]);
  });

  it('tras una salida fuera de rango en una apertura de hora (T+1h), ese cierre cuenta risk:max_open_bots y reabre recién en T+2h', () => {
    // Hora 0: compra a 100,5 y a 100 y la última vela de 15m (la última de la hora) cierra en 99,5, bajo el piso (la mecha llega a 99,3 para que
    // el cierre quede adentro del rango nuevo [99,3; 102] y la decisión de T+1h sea un setup). Sale en la apertura de T+1h. Hora 1: vuelve a 101.
    const hour0: Bar4[] = [...flat(101, 9), DIP, [100.4, 100.4, 99.9, 99.9], [99.9, 99.9, 99.3, 99.5]];
    const hour1: Bar4[] = [[99.6, 101, 99.6, 101], ...flat(101, 11)];
    const result = run([...hour0, ...hour1, ...flat(101, 3)], { funding: [decisionRate], spec: { hourly: anyAdxHourly } });
    const first = tradeOf(result, 0);
    expect(first.exitReason).toBe('out_of_range');
    expect(first.closedAt).toBe(T + H);
    expect(result.signals.map((s) => [stamp(s.t), s.outcome, s.code ?? null])).toEqual([
      [stamp(T), 'taken', null],
      [stamp(T + H), 'risk_rejected', 'risk:max_open_bots'],
      [stamp(T + 2 * H), 'taken', null],
    ]);
    expect(result.trades).toHaveLength(2);
    expect(tradeOf(result, 1).openedAt).toBe(T + 2 * H);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('funding (decisión 8: se aplica antes de las salidas y entradas programadas)', () => {
  const eight = T + 5 * H; // 08:00 UTC del 5 de enero
  const tail = (first: Bar4, price: number, count: number): Bar4[] => [first, ...flat(price, count)];
  const rows = (mark: number): FundingRateRow[] => [decisionRate, fundingAt(eight, 0.0001, mark)];

  it('la fila de las 08:00 con inventario largo se paga: -(0,6 × 100,4 × 0,0001)', () => {
    // Abre a las 03:00, compra a 100,5 (q = 0,6) y sigue ahí hasta las 08:30. La fila de las 08:00 (marca 100,4) la paga la posición larga.
    const result = run(tail(DIP, 100.4, 65), { funding: rows(100.4) });
    expect(tradeOf(result, 0).fundingUsdt).toBeCloseTo(-0.006024, 10);
    expect(tradeOf(result, 0).exitReason).toBe('end_of_data');
  });

  it('con inventario 0 la fila de las 08:00 no cobra ni paga nada', () => {
    const result = run(tail([101, 101, 101, 101], 101, 65), { funding: rows(101) });
    expect(tradeOf(result, 0).context.fills).toBe(0);
    expect(tradeOf(result, 0).fundingUsdt).toBe(0);
  });

  it('una salida fuera de rango a las 08:00 paga la fila de las 08:00 con el inventario que tenía: -(1,2 × 100 × 0,0001)', () => {
    // Compra a 100,5 a las 03:00, aguanta y a las 07:45 baja: compra a 100 (q = 1,2). La vela de 15m de las 07:45 cierra en 99,5 y sale en la
    // apertura de las 08:00, la misma franja de la fila de funding: la posición estaba abierta en la liquidación.
    const bars: Bar4[] = [DIP, ...flat(100.4, 56), [100.4, 100.4, 99.9, 99.9], [99.9, 99.9, 99.7, 99.7], [99.7, 99.7, 99.5, 99.5], ...flat(99.6, 6)];
    const result = run(bars, { funding: rows(100) });
    const grid = tradeOf(result, 0);
    expect(grid.exitReason).toBe('out_of_range');
    expect(grid.closedAt).toBe(eight);
    expect(grid.fundingUsdt).toBeCloseTo(-0.012, 10);
  });

  it('una entrada que abre justo en las 08:00 no paga la fila de las 08:00, aunque quede con inventario', () => {
    // La cabeza termina a las 08:00 (la serie arranca una hora antes para que el cierre caiga a la mitad del rango). Abre a las 08:00 y compra a 100,5.
    const head = triangleCandles5m(105, 100, 102, 24, T0 - H);
    const result = run(tail(DIP, 100.4, 5), { head, funding: [fundingAt(eight - 8 * H, 0.0001, 100), fundingAt(eight, 0.0001, 100.4)], spec: { from: eight - M5_MS } });
    const grid = tradeOf(result, 0);
    expect(grid.openedAt).toBe(eight);
    expect(grid.context.fills).toBe(1);
    expect(grid.fundingUsdt).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('huecos de datos', () => {
  const candlesOf = (bars: readonly Bar4[], head = gridHead()): Candle[] => continued(head, handCandles5m(T, bars));

  it('sin la vela de 5m de la apertura: entriesDropped, ningún grid, y la hora siguiente se salta por 1h_stale', () => {
    // Falta la vela de T. Sin ella tampoco existe la vela de 1h [T, T+1h): en T+1h la última vela de 1h cerrada es la anterior.
    const full = candlesOf(flat(101, 14));
    const reduced = full.filter((c) => c.openTime !== T);
    const data = gridScenarioData(reduced, { funding: [decisionRate] });
    const result = runGridHourlyBacktest(data, gridSpec(data));
    expect(result.dataNotes.entriesDropped).toBe(1);
    expect(result.trades).toEqual([]);
    expect(result.gapSkips).toEqual({ '1h': 0, '1h_stale': 1 });
    expect(result.signals).toEqual([
      { t: T, strategy: 'grid1h', symbol: 'BTCUSDT', outcome: 'taken' },
      { t: T + H, strategy: 'grid1h', symbol: 'BTCUSDT', outcome: 'skipped_gap' },
    ]);
  });

  it('sin una vela de 5m con el grid abierto: openTradeGaps5m y no avanza ese paso (la compra de esa vela no ocurre)', () => {
    // Velas: T flat 101 (abre), T+5m la caída a 100,4 (falta), T+10m sube a 101,1. Con la vela de T+5m habría 2 llenados y 1 ciclo; sin ella, 0.
    const bars: Bar4[] = [[101, 101, 101, 101], DIP, RISE, ...flat(101.1, 3)];
    const full = candlesOf(bars);
    const missing = T + M5_MS;
    const gapRaw = { candles15m: aggregate(full, '15m'), candles1h: aggregate(full, '1h') };
    const withGap = gridScenarioData(full.filter((c) => c.openTime !== missing), { funding: [decisionRate], raw: gapRaw });
    const gap = runGridHourlyBacktest(withGap, gridSpec(withGap));
    expect(gap.dataNotes.openTradeGaps5m).toBe(1);
    expect(tradeOf(gap, 0).context.fills).toBe(0);
    // Control: con todas las velas, la caída compra a 100,5 y la subida vende a 101: 2 llenados, 1 ciclo y ningún hueco.
    const complete = gridScenarioData(full, { funding: [decisionRate] });
    const control = runGridHourlyBacktest(complete, gridSpec(complete));
    expect(control.dataNotes.openTradeGaps5m).toBe(0);
    expect(tradeOf(control, 0).context.fills).toBe(2);
    expect(tradeOf(control, 0).context.cycles).toBe(1);
  });

  it('sin la vela de 15m con el grid abierto: openTradeGaps15m y no se mira el fuera de rango en ese cierre (sale en el siguiente)', () => {
    // Sin la vela de 15m [T, T+15m) (cierra en 99,5, bajo el piso) el grid sigue; la siguiente (cierra en 99,6) sí lo saca, en la apertura de T+30m.
    const bars: Bar4[] = [DIP, [100.4, 100.4, 99.9, 99.9], [99.9, 99.9, 99.5, 99.5], [99.6, 99.7, 99.4, 99.6], ...flat(99.6, 4)];
    const full = candlesOf(bars);
    const m15 = aggregate(full, '15m').filter((c) => c.openTime !== T);
    const data = gridScenarioData(full, { funding: [decisionRate], raw: { candles15m: m15 } });
    const result = runGridHourlyBacktest(data, gridSpec(data, { to: T + 35 * MIN, hourly: anyAdxHourly }));
    expect(result.dataNotes.openTradeGaps15m).toBe(1);
    const grid = tradeOf(result, 0);
    expect(grid.exitReason).toBe('out_of_range');
    expect(grid.closedAt).toBe(T + 30 * MIN);
  });

  it('con un hueco en la ventana de 80 velas de 1h se salta la decisión: skipped_gap por la serie 1h', () => {
    const head = gridHead();
    const hours = aggregate(head, '1h').filter((c) => c.openTime !== T0 + 50 * H);
    const data = gridScenarioData(continued(head, handCandles5m(T, flat(101, 3))), { funding: [decisionRate], raw: { candles1h: hours } });
    const result = runGridHourlyBacktest(data, gridSpec(data, { to: T + 15 * MIN }));
    expect(result.gapSkips).toEqual({ '1h': 1, '1h_stale': 0 });
    expect(result.signals).toEqual([{ t: T, strategy: 'grid1h', symbol: 'BTCUSDT', outcome: 'skipped_gap' }]);
    expect(result.trades).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('límite diario (el día UTC)', () => {
  /**
   * Hora `h` con una pérdida: compra a 100,5 y más abajo, y la última vela de 15m... la tercera vela de 5m cierra en `low`, bajo el piso (cada hora
   * 0,3 más abajo que la anterior, porque el piso de la hora siguiente es el mínimo de la anterior). Sale en la apertura de la cuarta vela y el
   * resto de la hora queda en 101. Sin filtro de ADX: la serie repetida no es lo que se prueba.
   */
  function losingHour(h: number): Bar4[] {
    const low = 99.6 - 0.3 * h;
    return [DIP, [100.4, 100.4, 99.9, 99.9], [99.9, 99.9, low, low], [low + 0.1, 101, low + 0.1, 101], ...flat(101, 8)];
  }
  const threeLosses = [...losingHour(0), ...losingHour(1), ...losingHour(2), ...flat(101, 3)];
  const loose = { hourly: anyAdxHourly };

  it('3 grids perdedores seguidos en el día bloquean el cuarto: risk:daily_losses y ningún grid nuevo', () => {
    const result = run(threeLosses, { funding: [decisionRate], spec: { ...loose, risk: { maxDailyLossPct: undefined } } });
    expect(result.trades).toHaveLength(3);
    for (const grid of result.trades) expect(grid.netPnlUsdt).toBeLessThan(0);
    const blocked = result.signals.filter((s) => s.outcome === 'risk_rejected');
    expect(blocked.map((s) => [stamp(s.t), s.code])).toEqual([[stamp(T + 3 * H), 'risk:daily_losses']]);
  });

  it('control: si el máximo es 4 pérdidas seguidas, el cuarto grid abre en T+3h', () => {
    const result = run(threeLosses, { funding: [decisionRate], spec: { ...loose, risk: { maxDailyLossPct: undefined, maxConsecutiveLossesPerDay: 4 } } });
    expect(result.signals.filter((s) => s.outcome === 'risk_rejected')).toEqual([]);
    expect(result.trades).toHaveLength(4);
    expect(tradeOf(result, 3).openedAt).toBe(T + 3 * H);
  });

  it('un día en -3% del capital bloquea: una pérdida de más de 3 USDT con capital 100 da risk:daily_losses en la decisión siguiente', () => {
    // Sale en la apertura de la cuarta vela con un hueco: abre en 97,5 y vende 1,2 a 97,5 × 0,9995 = 97,45125: pérdida de 1,2 × (100,25 - 97,45125)
    // = 3,358 más comisiones, es decir un -3,4% del capital del día. Se aísla de las 3 pérdidas seguidas con un máximo de 10.
    const bars: Bar4[] = [DIP, [100.4, 100.4, 99.9, 99.9], [99.9, 99.9, 99.5, 99.5], [97.5, 101, 97.5, 101], ...flat(101, 8), ...flat(101, 14)];
    const result = run(bars, { funding: [decisionRate], spec: { ...loose, risk: { maxConsecutiveLossesPerDay: 10 } } });
    expect(tradeOf(result, 0).netPnlUsdt).toBeLessThan(-3);
    expect(result.trades).toHaveLength(1);
    expect(result.signals.filter((s) => s.outcome === 'risk_rejected').map((s) => [stamp(s.t), s.code])).toContainEqual([stamp(T + H), 'risk:daily_losses']);
    // Control: con un tope de pérdida diaria de 5%, el día no se bloquea y la hora siguiente abre.
    const control = run(bars, { funding: [decisionRate], spec: { ...loose, risk: { maxConsecutiveLossesPerDay: 10, maxDailyLossPct: 0.05 } } });
    expect(control.signals.filter((s) => s.code === 'risk:daily_losses')).toEqual([]);
    expect(tradeOf(control, 1).openedAt).toBe(T + H);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe('capital compuesto', () => {
  // Primera hora: el grid calculado a mano (pierde 0,92955012 y sale en la apertura de T+15m); en T+1h se decide con el capital que quedó.
  const bars: Bar4[] = [DIP, [100.4, 100.4, 99.9, 99.9], [99.9, 99.9, 99.5, 99.5], [99.6, 101, 99.6, 101], ...flat(101, 8), ...flat(101, 4)];
  const funding = [decisionRate, fundingAt(T + M5_MS, 0.0001, 100)];

  it('el segundo grid usa el capital que dejó el primero: capital del grid, 1R, cantidad de grillas y cantidad por orden', () => {
    const result = run(bars, { funding, spec: { hourly: anyAdxHourly } });
    const first = tradeOf(result, 0);
    const second = tradeOf(result, 1);
    expect(first.netPnlUsdt).toBeCloseTo(-0.92955012, 8);
    expect(second.capitalAtOpen).toBeCloseTo(99.07044988, 8);
    expect(second.gridCapitalUsdt).toBeCloseTo(99.07044988, 8);
    // 1R = 1,5% de 99,07044988 = 1,486056748.
    expect(second.riskUsdt).toBeCloseTo(1.486056748, 8);
    // Rango [99,5; 102] (la mecha de la hora 0 llegó a 99,5): 6 grillas, niveles de 99,5 a 102 y cantidad ceil(60 ÷ 99,5 = 0,603) = 0,604.
    expect(second.context.lowerPrice).toBe(99.5);
    expect(second.context.grids).toBe(6);
    expect(second.context.levels).toEqual([99.5, 99.92, 100.33, 100.75, 101.17, 101.58, 102]);
    expect(second.context.quantityPerGrid).toBe(0.604);
    // Nocional: 0,604 × (99,5 + 99,92 + 100,33 + 100,75 + 101,17 + 101,58) = 364,363; ÷ 99,07 = 3,68: 4x.
    expect(second.context.leverage).toBe(4);
  });

  it('una caída del capital más allá del `stageDrawdownPause` no corta la corrida: se anota y el segundo grid abre igual', () => {
    // Con un umbral de 0,5% el primer grid (-0,93%) ya lo cruza: el cierre queda anotado y el segundo grid abre.
    const result = run(bars, { funding, spec: { hourly: anyAdxHourly, risk: { stageDrawdownPause: 0.005 } } });
    expect(result.stageDrawdownWouldPauseAt).toBe(T + 15 * MIN);
    expect(result.trades).toHaveLength(2);
    // Control: con el umbral por defecto (30%) nunca se anota.
    expect(run(bars, { funding, spec: { hourly: anyAdxHourly } }).stageDrawdownWouldPauseAt).toBeNull();
  });
});
