// Prueba planGridNeutral (TB-8): ejemplo resuelto a mano ($20 y $50), rechazos con su código, redondeo a los
// filtros del par, resta de grillas hasta el mínimo y las invariantes del plan (pérdida, separación, límites).
import { describe, expect, it } from 'vitest';
import { parseGridConfig, type GridConfig } from '../../config/grid.js';
import { defaultRiskConfig, type RiskConfig } from '../../config/risk.js';
import type { SymbolFilters } from '../../exchange/types.js';
import type { HlcBar } from '../../indicators/index.js';
import type { RegimeReading } from '../../regime/detector.js';
import { planGridNeutral, type GridPlan, type GridPlanInput } from './plan.js';

const sol: SymbolFilters = {
  symbol: 'SOLUSDT',
  tickSize: 0.01,
  tickDecimals: 2,
  stepSize: 0.01,
  stepDecimals: 2,
  minQty: 0.01,
  minNotional: 5,
};

const lateral: RegimeReading = {
  raw: 'lateral',
  confirmed: 'lateral',
  values: { close: 150, emaFast: 150, emaSlow: 150, adx: 15, bbWidth: 0.02, bbWidthMedian: 0.03 },
};

/** 60 velas iguales: máximo 152, mínimo 148, cierre 150. El rango es 148-152 y el ATR(14) es 4. */
function flatBars(count = 60, high = 152, low = 148, close = 150): HlcBar[] {
  return Array.from({ length: count }, () => ({ high, low, close }));
}

function input(overrides: Partial<GridPlanInput> = {}): GridPlanInput {
  return {
    capital: 20,
    candles: flatBars(),
    regime: lateral,
    funding: { lastFundingRate: 0.0001 },
    filters: sol,
    ...overrides,
  };
}

function expectPlan(result: ReturnType<typeof planGridNeutral>): GridPlan {
  if (!result.ok) throw new Error(`rechazo inesperado: ${result.code} ${result.reason}`);
  return result;
}

function expectRejected(result: ReturnType<typeof planGridNeutral>, code: string): void {
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.code).toBe(code);
  expect(result.reason.length).toBeGreaterThan(10);
}

function isMultiple(value: number, step: number): boolean {
  const ratio = value / step;
  return Math.abs(ratio - Math.round(ratio)) < 1e-6;
}

function withConfig(overrides: Record<string, unknown>): GridConfig {
  return parseGridConfig(overrides);
}

describe('planGridNeutral: ejemplo resuelto a mano', () => {
  // Rango 148-152, ATR 4 -> stops 144 y 156. N máx = floor(4 / (152 * 0.004)) = 6.
  // Con $20 el presupuesto es 1 USDT: q total ~0,17; a 6 y 5 grillas la orden en el piso no llega a 5 USDT
  // (0,02 y 0,03 por 148); con 4 grillas, 0,04 * 148 = 5,92 sí.
  it('con $20 arma 4 grillas de 0,04 SOL, 2x, y pérdida máxima bajo 1 USDT', () => {
    const plan = expectPlan(planGridNeutral(input()));
    expect(plan).toMatchObject({
      symbol: 'SOLUSDT',
      lowerPrice: 148,
      upperPrice: 152,
      grids: 4,
      mode: 'arithmetic',
      leverage: 2,
      marginMode: 'isolated',
      // Niveles de abajo 148+149+150+151 = 598: 0,04 * 598 / 2x = 11,96.
      investment: 11.96,
      stopBottomPrice: 144,
      stopTopPrice: 156,
      closePositionsOnStop: true,
      gridStep: 1,
      quantityPerGrid: 0.04,
    });
    // Peor caso corto: stop top 156 con deslizamiento en contra = 156,078. Niveles 149..152, q 0,04 por orden:
    // 0,04 * (22,312 + 0,0005 * (602 + 4 * 156,078)) = 0,91700624.
    expect(plan.maxLossUsdt).toBeCloseTo(0.91700624, 6);
    expect(plan.context.atr).toBeCloseTo(4, 9);
    expect(plan.context.adx).toBe(15);
    expect(plan.context.rangeWidth).toBeCloseTo(4 / 150, 9);
  });

  it('con $50 el presupuesto crece y salen 6 grillas de 0,07 SOL', () => {
    const plan = expectPlan(planGridNeutral(input({ capital: 50 })));
    expect(plan.grids).toBe(6);
    expect(plan.quantityPerGrid).toBe(0.07);
    expect(plan.leverage).toBe(2);
    expect(plan.maxLossUsdt).toBeLessThanOrEqual(2.5);
    expect(plan.maxLossUsdt).toBeGreaterThan(2);
  });

  it('la ganancia por grilla es neta de comisión maker', () => {
    const plan = expectPlan(planGridNeutral(input()));
    // (1 - 0,0002) * (1 / 148) - 2 * 0,0002 = 0,00635541...
    expect(plan.profitPerGridRate).toBeCloseTo(0.00635541, 7);
    expect(plan.profitPerGridUsdt).toBeCloseTo(0.037624, 5);
  });

  it('con $2000 llega a 6 grillas (tope por separación) sin pasar de 5x', () => {
    const plan = expectPlan(planGridNeutral(input({ capital: 2000 })));
    expect(plan.grids).toBe(6);
    expect(plan.leverage).toBeLessThanOrEqual(5);
  });
});

describe('planGridNeutral: rechazos', () => {
  it('régimen dudoso se rechaza aunque raw sea lateral', () => {
    const regime: RegimeReading = { ...lateral, raw: 'lateral', confirmed: 'dudoso' };
    expectRejected(planGridNeutral(input({ regime })), 'not_lateral');
  });

  it('régimen de tendencia se rechaza', () => {
    expectRejected(planGridNeutral(input({ regime: { ...lateral, confirmed: 'tendencia_alcista' } })), 'not_lateral');
    expectRejected(planGridNeutral(input({ regime: { ...lateral, confirmed: 'tendencia_bajista' } })), 'not_lateral');
  });

  it('funding de +0,0005 y -0,0005 rechaza; 0,00049 y -0,00049 pasan', () => {
    expectRejected(planGridNeutral(input({ funding: { lastFundingRate: 0.0005 } })), 'funding_extreme');
    expectRejected(planGridNeutral(input({ funding: { lastFundingRate: -0.0005 } })), 'funding_extreme');
    expect(planGridNeutral(input({ funding: { lastFundingRate: 0.00049 } })).ok).toBe(true);
    expect(planGridNeutral(input({ funding: { lastFundingRate: -0.00049 } })).ok).toBe(true);
  });

  it('funding NaN es entrada inválida', () => {
    expectRejected(planGridNeutral(input({ funding: { lastFundingRate: Number.NaN } })), 'invalid_input');
  });

  it('menos velas que rangeCandles rechaza con insufficient_candles; justo 40 pasa', () => {
    expectRejected(planGridNeutral(input({ candles: flatBars(39) })), 'insufficient_candles');
    expectRejected(planGridNeutral(input({ candles: [] })), 'insufficient_candles');
    expect(planGridNeutral(input({ candles: flatBars(40) })).ok).toBe(true);
  });

  it('capital cero, negativo, NaN o infinito es entrada inválida', () => {
    for (const capital of [0, -20, Number.NaN, Number.POSITIVE_INFINITY]) {
      expectRejected(planGridNeutral(input({ capital })), 'invalid_input');
    }
  });

  it('velas con NaN en el rango es entrada inválida', () => {
    const candles = flatBars();
    candles[50] = { high: Number.NaN, low: 148, close: 150 };
    expectRejected(planGridNeutral(input({ candles })), 'invalid_input');
    const closeNaN = flatBars();
    closeNaN[59] = { high: 152, low: 148, close: Number.NaN };
    expectRejected(planGridNeutral(input({ candles: closeNaN })), 'invalid_input');
  });

  it('un stop bottom que queda en cero o negativo es entrada inválida', () => {
    // Rango 1-200: el ATR es ~199 y el piso menos un ATR es negativo.
    expectRejected(planGridNeutral(input({ candles: flatBars(60, 200, 1, 100) })), 'invalid_input');
  });

  it('un rango angosto (menos de 4 grillas de 0,40%) rechaza con range_too_narrow', () => {
    // 149,5-150,5: floor(1 / (150,5 * 0,004)) = 1.
    expectRejected(planGridNeutral(input({ candles: flatBars(60, 150.5, 149.5) })), 'range_too_narrow');
  });

  it('el mensaje de range_too_narrow es legible: sin coma flotante cruda y con el porcentaje', () => {
    const result = planGridNeutral(input({ candles: flatBars(60, 150.5, 149.5) }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).not.toMatch(/\d\.\d{5,}/);
    expect(result.reason).toMatch(/0\.40%/);
    expect(result.reason).toMatch(/entran 1 y el mínimo es 4/);
  });

  it('un rango sin ancho (todas las velas iguales) es entrada inválida o range_too_narrow, nunca un plan', () => {
    const result = planGridNeutral(input({ candles: flatBars(60, 150, 150, 150) }));
    expect(result.ok).toBe(false);
  });

  it('justo 4 grillas de separación mínima pasa; apenas menos de 4 rechaza', () => {
    // Ancho = 4 * 0,004 * techo. Con techo 200: ancho 3,2 -> piso 196,8: exacto 4 grillas.
    const exact = planGridNeutral(input({ candles: flatBars(60, 200, 196.8, 198), capital: 1000 }));
    expect(exact.ok).toBe(true);
    const short = planGridNeutral(input({ candles: flatBars(60, 200, 196.81, 198), capital: 1000 }));
    expectRejected(short, 'range_too_narrow');
  });

  it('un capital chico rechaza con min_notional_per_grid', () => {
    expectRejected(planGridNeutral(input({ capital: 5 })), 'min_notional_per_grid');
  });

  it('low_profit forzado por configuración', () => {
    expectRejected(planGridNeutral(input({ config: withConfig({ minProfitToFeeRatio: 100 }) })), 'low_profit');
  });

  it('un rechazo de TB-11 pasa tal cual: maxLeverage 1 da max_leverage', () => {
    const riskConfig: RiskConfig = { ...defaultRiskConfig, maxLeverage: 1 };
    const result = planGridNeutral(input({ riskConfig }));
    expectRejected(result, 'max_leverage');
  });

  it('un lado nunca devuelve ok con NaN en ningún campo', () => {
    const plan = expectPlan(planGridNeutral(input()));
    for (const [key, value] of Object.entries(plan)) {
      if (typeof value === 'number') expect(Number.isFinite(value), key).toBe(true);
    }
  });
});

describe('planGridNeutral: rango', () => {
  it('solo cuentan las últimas rangeCandles velas', () => {
    const old = flatBars(30, 500, 10, 100);
    const plan = expectPlan(planGridNeutral(input({ candles: [...old, ...flatBars(40)], capital: 500 })));
    expect(plan.lowerPrice).toBe(148);
    expect(plan.upperPrice).toBe(152);
  });

  it('con rangeCandles 30 cuentan 30 velas', () => {
    const candles = [...flatBars(20, 500, 10, 100), ...flatBars(10, 160, 140, 150), ...flatBars(30)];
    const plan = expectPlan(planGridNeutral(input({ candles, capital: 500, config: withConfig({ rangeCandles: 30 }) })));
    expect(plan.lowerPrice).toBe(148);
    expect(plan.upperPrice).toBe(152);
  });

  it('un extremo de la última vela y de la primera de las 40 cuenta', () => {
    const candles = flatBars(60);
    candles[20] = { high: 153, low: 148, close: 150 };
    candles[59] = { high: 152, low: 147, close: 150 };
    const plan = expectPlan(planGridNeutral(input({ candles, capital: 100 })));
    expect(plan.upperPrice).toBe(153);
    expect(plan.lowerPrice).toBe(147);
  });

  it('una vela de la posición 19 (fuera de las 40) no cuenta', () => {
    const candles = flatBars(60);
    candles[19] = { high: 190, low: 148, close: 150 };
    expect(expectPlan(planGridNeutral(input({ candles, capital: 100 }))).upperPrice).toBe(152);
  });

  it('no modifica las velas de entrada', () => {
    const candles = flatBars(60);
    const copy = structuredClone(candles);
    planGridNeutral(input({ candles }));
    expect(candles).toEqual(copy);
  });
});

describe('planGridNeutral: redondeo a los filtros del par', () => {
  const alt: SymbolFilters = {
    symbol: 'ALTUSDT',
    tickSize: 0.0001,
    tickDecimals: 4,
    stepSize: 0.001,
    stepDecimals: 3,
    minQty: 0.001,
    minNotional: 5,
  };

  it('piso y stop bottom bajan al tick; techo y stop top suben', () => {
    // Mínimo 0,12346 -> piso 0,1234; máximo 0,13021 -> techo 0,1303.
    const candles = flatBars(60, 0.13021, 0.12346, 0.1268);
    const plan = expectPlan(planGridNeutral(input({ candles, filters: alt, capital: 50 })));
    expect(plan.lowerPrice).toBe(0.1234);
    expect(plan.upperPrice).toBe(0.1303);
    expect(isMultiple(plan.stopBottomPrice, 0.0001)).toBe(true);
    expect(isMultiple(plan.stopTopPrice, 0.0001)).toBe(true);
    // El stop sin redondear sería piso - ATR; el redondeado nunca queda más cerca del rango.
    expect(plan.stopBottomPrice).toBeLessThanOrEqual(plan.lowerPrice - plan.context.atr + 1e-9);
    expect(plan.stopTopPrice).toBeGreaterThanOrEqual(plan.upperPrice + plan.context.atr - 1e-9);
    // Y no queda un tick entero más lejos de lo necesario.
    expect(plan.stopBottomPrice).toBeGreaterThan(plan.lowerPrice - plan.context.atr - 0.0001 - 1e-9);
    expect(plan.stopTopPrice).toBeLessThan(plan.upperPrice + plan.context.atr + 0.0001 + 1e-9);
  });

  it('un extremo que ya es múltiplo del tick no se mueve (sin error de coma flotante)', () => {
    const candles = flatBars(60, 0.1303, 0.1234, 0.1268);
    const plan = expectPlan(planGridNeutral(input({ candles, filters: alt, capital: 50 })));
    expect(plan.lowerPrice).toBe(0.1234);
    expect(plan.upperPrice).toBe(0.1303);
  });

  it('la cantidad es múltiplo del step y cada orden cumple minNotional en el piso', () => {
    for (const capital of [20, 37, 50, 100, 333]) {
      const candles = flatBars(60, 0.13021, 0.12346, 0.1268);
      const result = planGridNeutral(input({ candles, filters: alt, capital }));
      if (!result.ok) continue;
      expect(isMultiple(result.quantityPerGrid, 0.001), `q con capital ${capital}`).toBe(true);
      expect(result.quantityPerGrid).toBeGreaterThanOrEqual(alt.minQty);
      expect(result.quantityPerGrid * result.lowerPrice).toBeGreaterThanOrEqual(alt.minNotional - 1e-9);
    }
  });

  it('con ticks de 4 decimales y capital $50 hay plan y la orden en el piso llega a minNotional', () => {
    const candles = flatBars(60, 0.13021, 0.12346, 0.1268);
    const plan = expectPlan(planGridNeutral(input({ candles, filters: alt, capital: 50 })));
    expect(plan.quantityPerGrid * plan.lowerPrice).toBeGreaterThanOrEqual(5 - 1e-9);
  });
});

describe('planGridNeutral: resta de grillas hasta el mínimo', () => {
  it('con un minNotional que solo 4 grillas cumplen, acepta exactamente 4', () => {
    // Con $20 el resultado de 4 grillas es q 0,04 * 148 = 5,92.
    const filters: SymbolFilters = { ...sol, minNotional: 5.92 };
    const plan = expectPlan(planGridNeutral(input({ filters })));
    expect(plan.grids).toBe(4);
  });

  it('un minNotional apenas mayor que lo que alcanza con 4 grillas rechaza con min_notional_per_grid', () => {
    const filters: SymbolFilters = { ...sol, minNotional: 5.93 };
    expectRejected(planGridNeutral(input({ filters })), 'min_notional_per_grid');
  });

  it('un minQty mayor que la cantidad por grilla también rechaza con min_notional_per_grid', () => {
    expectRejected(planGridNeutral(input({ filters: { ...sol, minQty: 0.05 } })), 'min_notional_per_grid');
  });

  it('un minNotional chico no resta grillas: se queda en el tope por separación', () => {
    const plan = expectPlan(planGridNeutral(input({ capital: 500, filters: { ...sol, minNotional: 1 } })));
    expect(plan.grids).toBe(6);
  });

  it('maxGrids en la configuración limita las grillas', () => {
    const plan = expectPlan(planGridNeutral(input({ capital: 500, config: withConfig({ maxGrids: 5 }) })));
    expect(plan.grids).toBe(5);
  });

  it('un rango muy ancho se limita a 50 grillas', () => {
    // 150-200: floor(50 / (200 * 0,004)) = 62 -> 50.
    const plan = expectPlan(
      planGridNeutral(input({ capital: 5000, candles: flatBars(60, 200, 150, 175), filters: { ...sol, minNotional: 5 } })),
    );
    expect(plan.grids).toBe(50);
  });
});

describe('planGridNeutral: invariantes', () => {
  const rangos: Array<[string, HlcBar[]]> = [
    ['148-152', flatBars()],
    ['100-130', flatBars(60, 130, 100, 115)],
    ['140-160', flatBars(60, 160, 140, 150)],
    ['9,5-10,5', flatBars(60, 10.5, 9.5, 10)],
  ];
  const capitales = [10, 20, 50, 100, 1000];

  for (const [nombre, candles] of rangos) {
    for (const capital of capitales) {
      it(`rango ${nombre} con $${capital}: si hay plan, cumple todos los límites`, () => {
        const result = planGridNeutral(input({ candles, capital }));
        if (!result.ok) {
          expect(result.reason.length).toBeGreaterThan(0);
          return;
        }
        expect(result.maxLossUsdt).toBeLessThanOrEqual(0.05 * capital + 1e-9);
        expect(result.maxLossUsdt).toBeGreaterThan(0);
        expect(result.gridStep / result.upperPrice).toBeGreaterThanOrEqual(0.004 - 1e-9);
        expect(result.grids).toBeGreaterThanOrEqual(4);
        expect(result.grids).toBeLessThanOrEqual(50);
        expect(result.leverage).toBeGreaterThanOrEqual(1);
        expect(result.leverage).toBeLessThanOrEqual(defaultRiskConfig.maxLeverage);
        expect(Number.isInteger(result.leverage)).toBe(true);
        expect(result.investment).toBeLessThanOrEqual(capital);
        expect(result.investment).toBeGreaterThan(0);
        const sumN = bottomSum(result, result.grids);
        expect(result.investment).toBe(Math.min(capital, Math.ceil(((result.quantityPerGrid * sumN) / result.leverage) * 100 - 1e-6) / 100));
        expect(result.leverage).toBe(Math.max(1, Math.ceil((result.quantityPerGrid * sumN) / capital - 1e-9)));
        expect(result.expectedQuantityPerOrder).toBe(result.quantityPerGrid);
        expect(result.profitPerGridRateMin).toBeLessThanOrEqual(result.profitPerGridRateMax);
        expect(result.profitPerGridRate).toBe(result.profitPerGridRateMax);
        expect(result.stopBottomPrice).toBeLessThan(result.lowerPrice);
        expect(result.stopTopPrice).toBeGreaterThan(result.upperPrice);
        expect(result.stopBottomPrice).toBeGreaterThan(0);
        expect(result.upperPrice).toBeGreaterThan(result.lowerPrice);
        expect(isMultiple(result.quantityPerGrid, sol.stepSize)).toBe(true);
        expect(result.quantityPerGrid * result.lowerPrice).toBeGreaterThanOrEqual(sol.minNotional - 1e-9);
        expect(result.quantityPerGrid * result.grids * Math.max(result.upperPrice, 0)).toBeGreaterThan(0);
      });
    }
  }

  it('el margen necesario (notional / apalancamiento) cabe en el capital', () => {
    const plan = expectPlan(planGridNeutral(input({ capital: 50 })));
    // Margen que pide Binance: cantidad · suma de los N niveles de abajo / apalancamiento.
    const margin = (plan.quantityPerGrid * bottomSum(plan, plan.grids)) / plan.leverage;
    expect(margin).toBeLessThanOrEqual(plan.investment + 1e-9);
    expect(plan.investment).toBeLessThanOrEqual(50);
  });

  it('un presupuesto del peor caso menor da una pérdida máxima menor', () => {
    const base = expectPlan(planGridNeutral(input({ capital: 200 })));
    const tight = expectPlan(planGridNeutral(input({ capital: 200, config: withConfig({ worstCaseLossBudget: 0.02 }) })));
    expect(tight.maxLossUsdt).toBeLessThanOrEqual(0.02 * 200 + 1e-9);
    expect(tight.maxLossUsdt).toBeLessThan(base.maxLossUsdt);
  });

  it('stopAtrMultiple 2 aleja los stops dos ATR', () => {
    const plan = expectPlan(planGridNeutral(input({ capital: 100, config: withConfig({ stopAtrMultiple: 2 }) })));
    expect(plan.stopBottomPrice).toBe(140);
    expect(plan.stopTopPrice).toBe(160);
  });
});

/** Niveles de la grilla (piso..techo) redondeados al tick, calculados por fuera del código de producción. */
function levelsOf(plan: GridPlan, tick = sol.tickSize): number[] {
  const step = (plan.upperPrice - plan.lowerPrice) / plan.grids;
  return Array.from({ length: plan.grids + 1 }, (_, k) => Number((Math.round((plan.lowerPrice + k * step) / tick) * tick).toFixed(8)));
}

/** Suma de los `count` niveles de abajo. */
function bottomSum(plan: GridPlan, count: number, tick = sol.tickSize): number {
  return levelsOf(plan, tick).slice(0, count).reduce((a, b) => a + b, 0);
}

/** Cantidad que arma Binance: inversión · apalancamiento · coef / suma de `count` niveles de abajo, hacia abajo al step. */
function binanceQuantity(plan: GridPlan, coef: number, stepSize: number, count: number, tick = sol.tickSize): number {
  const raw = (plan.investment * plan.leverage * coef) / bottomSum(plan, count, tick);
  return Math.floor(raw / stepSize + 1e-9) * stepSize;
}

/** Pérdida máxima orden por orden con niveles redondeados: largo niveles 0..N-1 contra stop bottom, corto 1..N contra stop top. */
function recomputedMaxLoss(plan: GridPlan, tick = sol.tickSize, slippage = defaultRiskConfig.slippageRate): number {
  const fee = defaultRiskConfig.takerFeeRate;
  const levels = levelsOf(plan, tick);
  const stopBottom = plan.stopBottomPrice * (1 - slippage);
  const stopTop = plan.stopTopPrice * (1 + slippage);
  const loss = (list: number[], stop: number) =>
    list.reduce((t, l) => t + plan.quantityPerGrid * (Math.abs(l - stop) + fee * (l + stop)), 0);
  return Math.max(loss(levels.slice(0, -1), stopBottom), loss(levels.slice(1), stopTop));
}

/** Velas con rango 140-150 y ATR ~9 (caso de QA). */
function qaBars(): HlcBar[] {
  const bars = flatBars(60, 149, 140, 145);
  bars[25] = { high: 150, low: 141, close: 145 };
  return bars;
}

describe('planGridNeutral: inversión y cantidad que arma Binance', () => {
  it('caso de QA: capital 1000, rango 140-150, ATR 9 da 16 grillas, 1x, inversión 509,31 y pérdida <= 5%', () => {
    const plan = expectPlan(planGridNeutral(input({ capital: 1000, candles: qaBars() })));
    expect(plan.lowerPrice).toBe(140);
    expect(plan.upperPrice).toBe(150);
    expect(plan.context.atr).toBeCloseTo(9, 1);
    expect(plan.grids).toBe(16);
    expect(plan.leverage).toBe(1);
    expect(plan.quantityPerGrid).toBe(0.22);
    expect(plan.investment).toBeCloseTo(509.31, 2);
    expect(plan.maxLossUsdt).toBeLessThanOrEqual(0.05 * 1000);
  });

  it('con $20 y 4 grillas la inversión es 11,96 y no pasa del capital', () => {
    const plan = expectPlan(planGridNeutral(input()));
    expect(plan.investment).toBe(11.96);
    expect(plan.investment).toBeLessThanOrEqual(20);
  });

  it('la cantidad que arma Binance (coef 1 y 0,8, suma de N y de N+1 niveles) nunca supera la del plan', () => {
    const rangos: HlcBar[][] = [flatBars(), flatBars(60, 130, 100, 115), qaBars(), flatBars(60, 10.5, 9.5, 10)];
    for (const coef of [1, 0.8]) {
      for (const count of ['N', 'N+1'] as const) {
        for (const candles of rangos) {
          for (let capital = 15; capital <= 1500; capital += 37) {
            const result = planGridNeutral(input({ candles, capital }));
            if (!result.ok) continue;
            const binance = binanceQuantity(result, coef, sol.stepSize, count === 'N' ? result.grids : result.grids + 1);
            const label = `coef ${coef} ${count} capital ${capital} rango ${result.lowerPrice}-${result.upperPrice}`;
            expect(binance, label).toBeLessThanOrEqual(result.quantityPerGrid + 1e-9);
            if (coef === 1 && count === 'N') expect(binance, label).toBeGreaterThan(0);
            expect(result.investment, label).toBeLessThanOrEqual(capital);
            expect(result.maxLossUsdt, label).toBeLessThanOrEqual(0.05 * capital + 1e-9);
            expect(result.expectedQuantityPerOrder, label).toBe(result.quantityPerGrid);
          }
        }
      }
    }
  });

  it('con coef 0,8 Binance arma menos que el plan y con coef 1 y N niveles arma exactamente el plan o menos', () => {
    const plan = expectPlan(planGridNeutral(input({ capital: 1000, candles: qaBars() })));
    const at08 = binanceQuantity(plan, 0.8, sol.stepSize, plan.grids);
    const at1 = binanceQuantity(plan, 1, sol.stepSize, plan.grids);
    expect(at08).toBeLessThan(plan.quantityPerGrid);
    expect(at1).toBeLessThanOrEqual(plan.quantityPerGrid + 1e-9);
    expect(at1).toBeGreaterThan(at08);
  });

  it('maxLossUsdt coincide con el recálculo orden por orden y no pasa del 5% en grillas grandes (rango ancho, 30 o más grillas)', () => {
    for (const capital of [2000, 5000, 20000]) {
      const plan = expectPlan(planGridNeutral(input({ capital, candles: flatBars(60, 200, 150, 175) })));
      expect(plan.grids).toBeGreaterThanOrEqual(30);
      expect(recomputedMaxLoss(plan)).toBeLessThanOrEqual(0.05 * capital + 1e-9);
      expect(plan.maxLossUsdt).toBeCloseTo(recomputedMaxLoss(plan), 6);
    }
  });

  it('con el presupuesto apretado la cantidad baja de a un paso y, si no llega a minQty, rechaza', () => {
    const loose = expectPlan(planGridNeutral(input({ capital: 1000, candles: qaBars() })));
    const tight = expectPlan(
      planGridNeutral(input({ capital: 1000, candles: qaBars(), config: withConfig({ worstCaseLossBudget: 0.04 }) })),
    );
    expect(tight.quantityPerGrid).toBeLessThan(loose.quantityPerGrid);
    expect(recomputedMaxLoss(tight)).toBeLessThanOrEqual(0.04 * 1000 + 1e-9);
    // Un paso más de cantidad ya pasaría el presupuesto (la cantidad es la máxima que entra).
    const oneMore = { ...tight, quantityPerGrid: tight.quantityPerGrid + sol.stepSize };
    if (tight.grids === loose.grids) expect(recomputedMaxLoss(oneMore)).toBeGreaterThan(0.04 * 1000 - 1e-9);
    // Presupuesto diminuto: ni un paso entra.
    const tiny = planGridNeutral(input({ capital: 1000, candles: qaBars(), config: withConfig({ worstCaseLossBudget: 0.0001 }) }));
    expect(tiny.ok).toBe(false);
    if (!tiny.ok) expect(['min_qty', 'min_notional_per_grid']).toContain(tiny.code);
  });

  it('en el borde del redondeo hacia arriba (inversión justo en un centavo) la cantidad de Binance no sube', () => {
    // SOL con step 0,001: la inversión exacta rara vez cae en un múltiplo de 0,01, así que el redondeo hacia arriba se ejerce.
    const fine: SymbolFilters = { ...sol, stepSize: 0.001, stepDecimals: 3, minQty: 0.001 };
    for (let capital = 20; capital <= 600; capital += 13) {
      const result = planGridNeutral(input({ capital, filters: fine, candles: qaBars() }));
      if (!result.ok) continue;
      expect(binanceQuantity(result, 1, 0.001, result.grids), `capital ${capital}`).toBeLessThanOrEqual(result.quantityPerGrid + 1e-9);
      expect(Math.round(result.investment * 100) / 100, `capital ${capital}`).toBeCloseTo(result.investment, 9);
    }
  });

  it('XRP (tick 0.0001, velas 2.0000-2.0327, capital 500) no deja un intervalo redondeado bajo 0,40% del techo', () => {
    const xrp: SymbolFilters = {
      symbol: 'XRPUSDT',
      tickSize: 0.0001,
      tickDecimals: 4,
      stepSize: 0.1,
      stepDecimals: 1,
      minQty: 0.1,
      minNotional: 5,
    };
    const result = planGridNeutral(input({ capital: 500, candles: flatBars(60, 2.0327, 2.0, 2.016), filters: xrp }));
    if (!result.ok) {
      expect(['range_too_narrow', 'min_notional_per_grid', 'low_profit']).toContain(result.code);
      return;
    }
    let previous = result.lowerPrice;
    let smallest = Infinity;
    for (let k = 1; k <= result.grids; k++) {
      const level = Math.round((result.lowerPrice + k * result.gridStep) * 1e4) / 1e4;
      smallest = Math.min(smallest, level - previous);
      previous = level;
    }
    expect(smallest).toBeGreaterThanOrEqual(0.004 * result.upperPrice - 1e-9);
  });
});

describe('planGridNeutral: rentabilidad y liquidación', () => {
  it('con minProfitToFeeRatio 25 prueba menos grillas (4 en vez de 6) y plan ok', () => {
    // Rango 148-152: ganancia contra el techo a 6 grillas ~0,40%, a 5 ~0,49%, a 4 ~0,62%; el umbral es 25 * 0,02% = 0,50%.
    const plan = expectPlan(planGridNeutral(input({ capital: 500, config: withConfig({ minProfitToFeeRatio: 25 }) })));
    expect(plan.grids).toBe(4);
    expect(plan.profitPerGridRateMin).toBeGreaterThan(25 * 0.0002);
  });

  it('con minProfitToFeeRatio 40 ninguna cantidad de grillas sirve y rechaza con low_profit', () => {
    expectRejected(planGridNeutral(input({ capital: 500, config: withConfig({ minProfitToFeeRatio: 40 }) })), 'low_profit');
  });

  it('la tasa mínima (techo) es menor que la máxima (piso) y low_profit filtra con la mínima', () => {
    const plan = expectPlan(planGridNeutral(input({ capital: 500 })));
    expect(plan.profitPerGridRateMin).toBeLessThan(plan.profitPerGridRateMax);
    // Paso 0,6667: (1 - 0,0002) * 0,6667 / (152 - 0,6667) - 0,0004 = 0,0040....
    expect(plan.profitPerGridRateMin).toBeCloseTo(0.004005, 5);
  });

  it('con maintenanceMarginRate alto no devuelve un plan cuya liquidación esté cerca del stop', () => {
    const riskConfig: RiskConfig = { ...defaultRiskConfig, maintenanceMarginRate: 0.5 };
    for (const capital of [20, 50, 500]) {
      const result = planGridNeutral(input({ capital, riskConfig }));
      if (result.ok) {
        // Si pasa, la liquidación larga y corta están al menos minLiqToStopRatio veces más lejos que el stop.
        const mid = (result.lowerPrice + result.upperPrice) / 2;
        const longEntry = mid - result.gridStep / 2;
        const liq = (longEntry * (1 - 1 / result.leverage)) / (1 - 0.5);
        expect(longEntry - liq).toBeGreaterThanOrEqual(2 * (longEntry - result.stopBottomPrice) - 1e-6);
      } else {
        expect(result.code, `capital ${capital}`).toBe('liquidation_too_close');
      }
    }
  });
});

describe('planGridNeutral: velas incoherentes', () => {
  const malas: Array<[string, HlcBar]> = [
    ['high < low', { high: 147, low: 148, close: 148 }],
    ['close sobre el high', { high: 152, low: 148, close: 153 }],
    ['close bajo el low', { high: 152, low: 148, close: 147 }],
    ['low cero', { high: 152, low: 0, close: 0 }],
    ['low negativo', { high: 152, low: -1, close: 150 }],
    ['high NaN', { high: Number.NaN, low: 148, close: 150 }],
    ['low NaN', { high: 152, low: Number.NaN, close: 150 }],
    ['close Infinity', { high: Number.POSITIVE_INFINITY, low: 148, close: Number.POSITIVE_INFINITY }],
  ];
  for (const [nombre, bar] of malas) {
    for (const posicion of [3, 19, 20, 59]) {
      it(`${nombre} en la posición ${posicion} (dentro o fuera de las últimas 40) es invalid_input`, () => {
        const candles = flatBars();
        candles[posicion] = bar;
        expectRejected(planGridNeutral(input({ capital: 500, candles })), 'invalid_input');
      });
    }
  }
});

describe('planGridNeutral: regresión del ejemplo de $20 en el borde de minNotional', () => {
  it('con minNotional 5,92 sigue armando 4 grillas con inversión 11,96 y 2x', () => {
    const plan = expectPlan(planGridNeutral(input({ filters: { ...sol, minNotional: 5.92 } })));
    expect(plan.grids).toBe(4);
    expect(plan.leverage).toBe(2);
    expect(plan.investment).toBe(11.96);
    expect(plan.quantityPerGrid * plan.lowerPrice).toBeGreaterThanOrEqual(5.92 - 1e-9);
  });

  it('con minNotional 5,93 rechaza con min_notional_per_grid', () => {
    expectRejected(planGridNeutral(input({ filters: { ...sol, minNotional: 5.93 } })), 'min_notional_per_grid');
  });
});
