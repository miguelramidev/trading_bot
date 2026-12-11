// Línea base de paridad de `stepGrid` (TB-44, parte 1): una secuencia fija de velas de 1h (oscilaciones con llenados y ciclos, stop bottom,
// stop top, apertura más allá de cada stop, vela quieta, plan real con costos reales) da exactamente la misma salida que el simulador de
// antes de extraer `grid-book.ts` (parte 2). La salida esperada está guardada abajo, en este mismo archivo; se generó con el código de
// `main` (GRID_SIM_DUMP=<ruta> la vuelve a volcar). Sin red ni reloj.
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SymbolFilters } from '../exchange/types.js';
import { planGridNeutral, type GridPlan } from '../strategies/grid-neutral/plan.js';
import { openGrid, stepGrid } from './grid-sim.js';
import type { Costs, GridPosition, SimCandle } from './types.js';

const HOUR = 3_600_000;
const FEES: Costs = { makerFeeRate: 0.001, takerFeeRate: 0.002, slippageRate: 0 };
const REAL: Costs = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.001 };

const sol: SymbolFilters = { symbol: 'SOLUSDT', tickSize: 0.01, tickDecimals: 2, stepSize: 0.01, stepDecimals: 2, minQty: 0.01, minNotional: 5 };

const bar = (hour: number, open: number, high: number, low: number, close: number): SimCandle => ({
  openTime: hour * HOUR,
  closeTime: hour * HOUR + HOUR - 1,
  open,
  high,
  low,
  close,
});

function realPlan(): GridPlan {
  const result = planGridNeutral({
    capital: 20,
    candles: Array.from({ length: 60 }, () => ({ high: 152, low: 148, close: 150 })),
    regime: { raw: 'lateral', confirmed: 'lateral', values: { close: 150, emaFast: 150, emaSlow: 150, adx: 15, bbWidth: 0.02, bbWidthMedian: 0.03 } },
    funding: { lastFundingRate: 0.0001 },
    filters: sol,
  });
  if (!result.ok) throw new Error(`rechazo inesperado: ${result.code}`);
  return result;
}

/** Plan a mano: niveles 90, 95, 100, 105, 110, 1 SOL por grilla, stops 85 y 115. */
const handPlan = (): GridPlan => ({ ...realPlan(), levels: [90, 95, 100, 105, 110], quantityPerGrid: 1, stopBottomPrice: 85, stopTopPrice: 115, maxLossUsdt: 20 });

/** Abre con la apertura de la primera vela y la pasa por `stepGrid` vela por vela hasta que cierre; devuelve cada paso. */
function run(plan: GridPlan, candles: readonly SimCandle[], costs: Costs): unknown[] {
  const first = candles[0] as SimCandle;
  let grid: GridPosition = openGrid(plan, first);
  const steps: unknown[] = [grid];
  for (const candle of candles) {
    const result = stepGrid(grid, candle, costs);
    steps.push(result);
    if ('closed' in result) break;
    grid = result.position;
  }
  return steps;
}

const oscillation = [bar(0, 100, 106, 99, 101), bar(1, 101, 104, 94, 96), bar(2, 96, 101, 94, 100), bar(3, 100, 111, 100, 109), bar(4, 109, 109, 104, 105), bar(5, 105, 105, 105, 105), bar(6, 105, 107, 84, 88)];

function scenarios(): Record<string, unknown[]> {
  return {
    oscillationFees: run(handPlan(), oscillation, FEES),
    oscillationReal: run(handPlan(), oscillation, REAL),
    stopBottomAfterFills: run(handPlan(), [bar(0, 100, 101, 94, 95), bar(1, 95, 96, 83, 90)], REAL),
    stopTopAfterFills: run(handPlan(), [bar(0, 100, 106, 100, 105), bar(1, 105, 117, 104, 112)], REAL),
    stopBottomOnFirstCandle: run(handPlan(), [bar(0, 100, 100, 80, 82)], FEES),
    stopTopOnFirstCandle: run(handPlan(), [bar(0, 100, 120, 100, 118)], FEES),
    openBeyondBottom: run(handPlan(), [bar(0, 100, 101, 91, 92), bar(1, 83, 84, 80, 81)], REAL),
    openBeyondTop: run(handPlan(), [bar(0, 100, 109, 100, 108), bar(1, 117, 118, 116, 117)], REAL),
    openAtStopTouching: run(handPlan(), [bar(0, 100, 101, 99, 100), bar(1, 85, 86, 84, 85)], FEES),
    realPlan: run(realPlan(), [bar(0, 150, 151.5, 148.6, 150.2), bar(1, 150.2, 152.4, 149.2, 151), bar(2, 151, 151, 147.8, 148.5), bar(3, 148.5, 157, 148.5, 156)], REAL),
  };
}

const round = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const current = round(scenarios()) as Record<string, unknown[]>;
const dumpTo = process.env.GRID_SIM_DUMP;
if (dumpTo !== undefined) writeFileSync(dumpTo, JSON.stringify(current, null, 1));

const EXPECTED: Record<string, unknown[]> = {
  oscillationFees: [{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":2,"cash":0,"feesUsdt":0,"fundingUsdt":0,"fills":0,"cycles":0,"riskUsdt":20},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":3,"cash":105,"feesUsdt":0.105,"fundingUsdt":0,"fills":1,"cycles":0,"riskUsdt":20}},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":1,"cash":-90,"feesUsdt":0.30000000000000004,"fundingUsdt":0,"fills":3,"cycles":1,"riskUsdt":20}},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":2,"cash":10,"feesUsdt":0.4,"fundingUsdt":0,"fills":4,"cycles":2,"riskUsdt":20}},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":4,"cash":225,"feesUsdt":0.615,"fundingUsdt":0,"fills":6,"cycles":2,"riskUsdt":20}},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":3,"cash":120,"feesUsdt":0.72,"fundingUsdt":0,"fills":7,"cycles":3,"riskUsdt":20}},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":3,"cash":120,"feesUsdt":0.72,"fundingUsdt":0,"fills":7,"cycles":3,"riskUsdt":20}},{"closed":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"closedAt":25200000,"exitReason":"stop_bottom","exitPrice":85,"riskUsdt":20,"grossPnlUsdt":5,"feesUsdt":1.345,"fundingUsdt":0,"netPnlUsdt":3.6550000000000002,"filledOrders":10,"totalOrders":4,"cycles":4}}],
  oscillationReal: [{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":2,"cash":0,"feesUsdt":0,"fundingUsdt":0,"fills":0,"cycles":0,"riskUsdt":20},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":3,"cash":105,"feesUsdt":0.021,"fundingUsdt":0,"fills":1,"cycles":0,"riskUsdt":20}},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":1,"cash":-90,"feesUsdt":0.06,"fundingUsdt":0,"fills":3,"cycles":1,"riskUsdt":20}},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":2,"cash":10,"feesUsdt":0.08,"fundingUsdt":0,"fills":4,"cycles":2,"riskUsdt":20}},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":4,"cash":225,"feesUsdt":0.12300000000000001,"fundingUsdt":0,"fills":6,"cycles":2,"riskUsdt":20}},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":3,"cash":120,"feesUsdt":0.14400000000000002,"fundingUsdt":0,"fills":7,"cycles":3,"riskUsdt":20}},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":3,"cash":120,"feesUsdt":0.14400000000000002,"fundingUsdt":0,"fills":7,"cycles":3,"riskUsdt":20}},{"closed":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"closedAt":25200000,"exitReason":"stop_bottom","exitPrice":84.915,"riskUsdt":20,"grossPnlUsdt":4.8300000000000125,"feesUsdt":0.28591500000000003,"fundingUsdt":0,"netPnlUsdt":4.544085000000012,"filledOrders":10,"totalOrders":4,"cycles":4}}],
  stopBottomAfterFills: [{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":2,"cash":0,"feesUsdt":0,"fundingUsdt":0,"fills":0,"cycles":0,"riskUsdt":20},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":1,"cash":-95,"feesUsdt":0.019,"fundingUsdt":0,"fills":1,"cycles":0,"riskUsdt":20}},{"closed":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"closedAt":7200000,"exitReason":"stop_bottom","exitPrice":84.915,"riskUsdt":20,"grossPnlUsdt":-15.169999999999987,"feesUsdt":0.12191500000000001,"fundingUsdt":0,"netPnlUsdt":-15.291914999999987,"filledOrders":2,"totalOrders":4,"cycles":0}}],
  stopTopAfterFills: [{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":2,"cash":0,"feesUsdt":0,"fundingUsdt":0,"fills":0,"cycles":0,"riskUsdt":20},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":3,"cash":105,"feesUsdt":0.021,"fundingUsdt":0,"fills":1,"cycles":0,"riskUsdt":20}},{"closed":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"closedAt":7200000,"exitReason":"stop_top","exitPrice":115.11499999999998,"riskUsdt":20,"grossPnlUsdt":-15.229999999999961,"feesUsdt":0.15811499999999998,"fundingUsdt":0,"netPnlUsdt":-15.388114999999962,"filledOrders":2,"totalOrders":4,"cycles":0}}],
  stopBottomOnFirstCandle: [{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":2,"cash":0,"feesUsdt":0,"fundingUsdt":0,"fills":0,"cycles":0,"riskUsdt":20},{"closed":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"closedAt":3600000,"exitReason":"stop_bottom","exitPrice":85,"riskUsdt":20,"grossPnlUsdt":-15,"feesUsdt":0.525,"fundingUsdt":0,"netPnlUsdt":-15.525,"filledOrders":2,"totalOrders":4,"cycles":0}}],
  stopTopOnFirstCandle: [{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":2,"cash":0,"feesUsdt":0,"fundingUsdt":0,"fills":0,"cycles":0,"riskUsdt":20},{"closed":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"closedAt":3600000,"exitReason":"stop_top","exitPrice":115,"riskUsdt":20,"grossPnlUsdt":-15,"feesUsdt":0.675,"fundingUsdt":0,"netPnlUsdt":-15.675,"filledOrders":2,"totalOrders":4,"cycles":0}}],
  openBeyondBottom: [{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":2,"cash":0,"feesUsdt":0,"fundingUsdt":0,"fills":0,"cycles":0,"riskUsdt":20},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":1,"cash":-95,"feesUsdt":0.019,"fundingUsdt":0,"fills":1,"cycles":0,"riskUsdt":20}},{"closed":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"closedAt":7200000,"exitReason":"stop_bottom","exitPrice":82.917,"riskUsdt":20,"grossPnlUsdt":-19.165999999999997,"feesUsdt":0.11991700000000001,"fundingUsdt":0,"netPnlUsdt":-19.285916999999998,"filledOrders":2,"totalOrders":4,"cycles":0}}],
  openBeyondTop: [{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":2,"cash":0,"feesUsdt":0,"fundingUsdt":0,"fills":0,"cycles":0,"riskUsdt":20},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":3,"cash":105,"feesUsdt":0.021,"fundingUsdt":0,"fills":1,"cycles":0,"riskUsdt":20}},{"closed":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"closedAt":7200000,"exitReason":"stop_top","exitPrice":117.11699999999999,"riskUsdt":20,"grossPnlUsdt":-19.23399999999998,"feesUsdt":0.160117,"fundingUsdt":0,"netPnlUsdt":-19.39411699999998,"filledOrders":2,"totalOrders":4,"cycles":0}}],
  openAtStopTouching: [{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":2,"cash":0,"feesUsdt":0,"fundingUsdt":0,"fills":0,"cycles":0,"riskUsdt":20},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[90,95,100,105,110],"quantityPerGrid":1,"stopBottomPrice":85,"stopTopPrice":115,"initialEmpty":2,"empty":2,"cash":0,"feesUsdt":0,"fundingUsdt":0,"fills":0,"cycles":0,"riskUsdt":20}},{"closed":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"closedAt":7200000,"exitReason":"stop_bottom","exitPrice":85,"riskUsdt":20,"grossPnlUsdt":-15,"feesUsdt":0.525,"fundingUsdt":0,"netPnlUsdt":-15.525,"filledOrders":2,"totalOrders":4,"cycles":0}}],
  realPlan: [{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[148,149,150,151,152],"quantityPerGrid":0.04,"stopBottomPrice":144,"stopTopPrice":156,"initialEmpty":2,"empty":2,"cash":0,"feesUsdt":0,"fundingUsdt":0,"fills":0,"cycles":0,"riskUsdt":0.91700624},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[148,149,150,151,152],"quantityPerGrid":0.04,"stopBottomPrice":144,"stopTopPrice":156,"initialEmpty":2,"empty":3,"cash":6.08,"feesUsdt":0.0036,"fundingUsdt":0,"fills":3,"cycles":1,"riskUsdt":0.91700624}},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[148,149,150,151,152],"quantityPerGrid":0.04,"stopBottomPrice":144,"stopTopPrice":156,"initialEmpty":2,"empty":4,"cash":12.2,"feesUsdt":0.007224,"fundingUsdt":0,"fills":6,"cycles":2,"riskUsdt":0.91700624}},{"position":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"levels":[148,149,150,151,152],"quantityPerGrid":0.04,"stopBottomPrice":144,"stopTopPrice":156,"initialEmpty":2,"empty":0,"cash":-11.72,"feesUsdt":0.012008,"fundingUsdt":0,"fills":10,"cycles":4,"riskUsdt":0.91700624}},{"closed":{"strategy":"grid","symbol":"SOLUSDT","side":"neutral","openedAt":0,"closedAt":14400000,"exitReason":"stop_top","exitPrice":156.15599999999998,"riskUsdt":0.91700624,"grossPnlUsdt":-0.13247999999999927,"feesUsdt":0.02307024,"fundingUsdt":0,"netPnlUsdt":-0.15555023999999926,"filledOrders":14,"totalOrders":4,"cycles":6}}],
};

describe('stepGrid: paridad con el simulador de antes de la parte 2', () => {
  it.skipIf(dumpTo !== undefined)('da la misma salida guardada en cada secuencia', () => {
    expect(Object.keys(current)).toEqual(Object.keys(EXPECTED));
    for (const name of Object.keys(EXPECTED)) expect(current[name], name).toEqual(EXPECTED[name]);
  });

  it('las secuencias llenan, ciclan y cierran por stop bottom y por stop top (no son salidas vacías)', () => {
    const closed = (name: string): { exitReason: string; filledOrders: number; cycles: number } | undefined =>
      (current[name]?.at(-1) as { closed?: { exitReason: string; filledOrders: number; cycles: number } }).closed;
    expect(closed('oscillationFees')?.exitReason).toBe('stop_bottom');
    expect(closed('oscillationFees')?.cycles).toBeGreaterThan(0);
    expect(closed('stopBottomAfterFills')?.exitReason).toBe('stop_bottom');
    expect(closed('stopTopAfterFills')?.exitReason).toBe('stop_top');
    expect(closed('openBeyondBottom')?.exitReason).toBe('stop_bottom');
    expect(closed('openBeyondTop')?.exitReason).toBe('stop_top');
    expect(closed('realPlan')?.exitReason).toBe('stop_top');
    expect(closed('openBeyondBottom')?.filledOrders).toBeGreaterThan(0);
  });
});
