// Prueba planHourlyGrid (TB-44): rango de las últimas 24/48 velas de 1h, bordes del ancho (1,5% y 6%), cierre dentro del rango,
// régimen, validación de velas y de la lectura de 1h, cantidad mínima por orden, apalancamiento (último motivo de rechazo),
// niveles iguales a los del Grid de 4h y pérdida máxima del peor caso.
import { describe, expect, it } from 'vitest';
import { defaultGridHourlyConfig, parseGridHourlyConfig, type GridHourlyConfig } from '../../config/grid-hourly.js';
import { parseRiskConfig, type RiskConfig } from '../../config/risk.js';
import type { SymbolFilters } from '../../exchange/types.js';
import type { HourlyTrendReading } from '../../regime/hourly.js';
import { roundedLevels } from '../grid-neutral/levels.js';
import { planHourlyGrid } from './plan.js';
import type { HourlyGridBar, HourlyGridInput, HourlyGridPlan } from './types.js';

const HOUR = 3_600_000;
const DECIDED_AT = Date.UTC(2025, 5, 10, 12, 0);
const risk: RiskConfig = defaultGridHourlyConfig.risk;

const BTC: SymbolFilters = {
  symbol: 'BTCUSDT',
  tickSize: 0.1,
  tickDecimals: 1,
  stepSize: 0.001,
  stepDecimals: 3,
  minQty: 0.001,
  minNotional: 100,
};
/** Par ficticio barato para probar el apalancamiento con números redondos: 1 unidad mínima, nocional mínimo 5. */
const CHEAP: SymbolFilters = {
  symbol: 'TESTUSDT',
  tickSize: 0.01,
  tickDecimals: 2,
  stepSize: 1,
  stepDecimals: 0,
  minQty: 1,
  minNotional: 5,
};

/**
 * `count` velas de 1h seguidas, la última cierra en DECIDED_AT. El piso del rango está en la 10.ª desde el final (su `low`)
 * y el techo en la 9.ª (su `high`); el resto queda dentro. `overrides` cambia velas por índice (negativo = desde el final).
 */
function makeBars(
  count: number,
  floor: number,
  ceiling: number,
  overrides: Record<number, Partial<HourlyGridBar>> = {},
): HourlyGridBar[] {
  const width = ceiling - floor;
  const base = { low: floor + 0.25 * width, high: floor + 0.75 * width, close: floor + 0.5 * width };
  const bars: HourlyGridBar[] = Array.from({ length: count }, (_, i) => ({ openTime: DECIDED_AT - (count - i) * HOUR, ...base }));
  const set = (index: number, patch: Partial<HourlyGridBar>): void => {
    const i = index < 0 ? count + index : index;
    bars[i] = { ...(bars[i] as HourlyGridBar), ...patch };
  };
  set(-10, { low: floor });
  set(-9, { high: ceiling });
  for (const [key, patch] of Object.entries(overrides)) set(Number(key), patch);
  return bars;
}

function reading(overrides: Partial<HourlyTrendReading> = {}): HourlyTrendReading {
  return {
    closedAt: DECIDED_AT,
    close: 101_000,
    adx: 15,
    emaFast: 101_000,
    emaSlow: 101_000,
    regime: 'grid',
    direction: 'ninguna',
    ...overrides,
  };
}

function makeInput(overrides: Partial<HourlyGridInput> = {}): HourlyGridInput {
  return {
    candles1h: makeBars(24, 100_000, 102_000),
    hourly: reading(),
    decidedAt: DECIDED_AT,
    capital: 1_000,
    filters: BTC,
    ...overrides,
  };
}

function plan(input: HourlyGridInput, config: GridHourlyConfig = defaultGridHourlyConfig, riskConfig: RiskConfig = risk): HourlyGridPlan {
  const result = planHourlyGrid(input, config, riskConfig);
  if (result.status !== 'plan') throw new Error(`se esperaba un plan y salió ${JSON.stringify(result)}`);
  return result.plan;
}

describe('planHourlyGrid: plan normal', () => {
  it('arma el plan con las cifras resueltas a mano (BTC 100.000–102.000, capital 1.000)', () => {
    // Ancho 2%: entran floor(2000 / (102000 × 0,004)) = floor(4,9) = 4 grillas. Paso 500. Cantidad = max(0,001, ceil(100/100000)) = 0,001.
    // Nocional = 0,001 × (100000 + 100500 + 101000 + 101500) = 403. Apalancamiento ceil(0,403) → mínimo 1.
    const p = plan(makeInput());
    expect(p.symbol).toBe('BTCUSDT');
    expect(p.decidedAt).toBe(DECIDED_AT);
    expect(p.lowerPrice).toBe(100_000);
    expect(p.upperPrice).toBe(102_000);
    expect(p.rangeWidthPct).toBeCloseTo(0.02, 12);
    expect(p.decisionClose).toBe(101_000);
    expect(p.grids).toBe(4);
    expect(p.levels).toEqual([100_000, 100_500, 101_000, 101_500, 102_000]);
    expect(p.quantityPerGrid).toBe(0.001);
    expect(p.notional).toBe(403);
    expect(p.leverage).toBe(1);
    expect(p.gridCapitalUsdt).toBe(1_000);
    expect(p.riskUsdt).toBeCloseTo(15, 9);
    expect(p.stopLossUsdt).toBeCloseTo(-15, 9);
    expect(p.takeProfitUsdt).toBeCloseTo(30, 9);
    expect(p.makerFeeRate).toBe(0.0002);
    expect(p.rangeWindowHours).toBe(24);
    expect(p.hourly).toEqual(reading());
  });

  it('con capitalFraction 0.5 el capital, el riesgo y el objetivo salen de la mitad del capital', () => {
    const p = plan(makeInput({ capital: 2_000 }), parseGridHourlyConfig({ capitalFraction: 0.5 }));
    expect(p.gridCapitalUsdt).toBe(1_000);
    expect(p.riskUsdt).toBeCloseTo(15, 9);
    expect(p.takeProfitUsdt).toBeCloseTo(30, 9);
  });

  it('con 48 velas la ventana es de 48 y rangeWindowHours lo dice', () => {
    const p = plan(makeInput({ candles1h: makeBars(48, 100_000, 102_000) }), parseGridHourlyConfig({ rangeCandles: 48 }));
    expect(p.rangeWindowHours).toBe(48);
    expect(p.lowerPrice).toBe(100_000);
  });
});

describe('planHourlyGrid: ancho del rango', () => {
  it('1,5% exacto pasa el chequeo de ancho y da range_too_narrow: con 0,40% de separación solo entran 3 grillas', () => {
    // 100000 → 101500: floor(1500 / (101500 × 0,004)) = floor(3,69) = 3 < minGrids 4.
    const result = planHourlyGrid(makeInput({ candles1h: makeBars(24, 100_000, 101_500) }), defaultGridHourlyConfig, risk);
    expect(result.status).toBe('rejected');
    if (result.status !== 'rejected') return;
    expect(result.code).toBe('range_too_narrow');
    expect(result.reason).toMatch(/entran 3/);
    expect(result.reason).toMatch(/mínimo es 4/);
  });

  it('1,4999% da range_width_out (no es un rechazo: no hay setup)', () => {
    const result = planHourlyGrid(makeInput({ candles1h: makeBars(24, 100_000, 101_499.9) }), defaultGridHourlyConfig, risk);
    expect(result).toEqual({ status: 'no_setup', code: 'range_width_out' });
  });

  it('6% exacto pasa el chequeo de ancho y arma el plan con las 14 grillas que entran', () => {
    // floor(6000 / (106000 × 0,004)) = floor(14,15) = 14; con 10.000 USDT el apalancamiento no molesta.
    const p = plan(makeInput({ candles1h: makeBars(24, 100_000, 106_000), capital: 10_000 }));
    expect(p.grids).toBe(14);
    expect(p.lowerPrice).toBe(100_000);
    expect(p.upperPrice).toBe(106_000);
    expect(p.rangeWidthPct).toBeCloseTo(0.06, 12);
  });

  it('6,0001% da range_width_out', () => {
    const result = planHourlyGrid(makeInput({ candles1h: makeBars(24, 100_000, 106_000.1), capital: 10_000 }), defaultGridHourlyConfig, risk);
    expect(result).toEqual({ status: 'no_setup', code: 'range_width_out' });
  });

  it('los extremos salen de la configuración, no de números fijos', () => {
    const config = parseGridHourlyConfig({ minRangeWidth: 0.025, maxRangeWidth: 0.03 });
    const at2 = planHourlyGrid(makeInput(), config, risk); // ancho 2% < 2,5%
    expect(at2).toEqual({ status: 'no_setup', code: 'range_width_out' });
    const at3 = planHourlyGrid(makeInput({ candles1h: makeBars(24, 100_000, 103_000) }), config, risk); // 3% exacto
    expect(at3.status).toBe('plan');
  });
});

describe('planHourlyGrid: cierre dentro del rango y régimen', () => {
  it('un cierre igual al piso da close_outside_range', () => {
    const candles1h = makeBars(24, 100_000, 102_000, { [-1]: { low: 100_000, close: 100_000 } });
    expect(planHourlyGrid(makeInput({ candles1h }), defaultGridHourlyConfig, risk)).toEqual({ status: 'no_setup', code: 'close_outside_range' });
  });

  it('un cierre igual al techo da close_outside_range', () => {
    const candles1h = makeBars(24, 100_000, 102_000, { [-1]: { high: 102_000, close: 102_000 } });
    expect(planHourlyGrid(makeInput({ candles1h }), defaultGridHourlyConfig, risk)).toEqual({ status: 'no_setup', code: 'close_outside_range' });
  });

  it('un cierre apenas dentro del rango (un tick sobre el piso) sí arma el plan', () => {
    const candles1h = makeBars(24, 100_000, 102_000, { [-1]: { low: 100_000, close: 100_000.1 } });
    expect(plan(makeInput({ candles1h })).lowerPrice).toBe(100_000);
  });

  it('el piso se redondea hacia abajo al tick: un cierre en el mínimo sin redondear queda dentro', () => {
    // El mínimo es 99.999,95 (no es múltiplo de 0,1): el piso baja a 99.999,9 y el cierre en 99.999,95 queda estrictamente dentro.
    const candles1h = makeBars(24, 100_000, 102_000, { [-1]: { low: 99_999.95, close: 99_999.95 } });
    const p = plan(makeInput({ candles1h }));
    expect(p.lowerPrice).toBe(99_999.9);
    expect(p.decisionClose).toBe(99_999.95);
  });

  it.each(['tendencia', 'ninguno'] as const)('el régimen %s da regime_not_grid', (regime) => {
    expect(planHourlyGrid(makeInput({ hourly: reading({ regime }) }), defaultGridHourlyConfig, risk)).toEqual({
      status: 'no_setup',
      code: 'regime_not_grid',
    });
  });

  it('el régimen grid sigue adelante aunque la dirección sea alcista', () => {
    expect(planHourlyGrid(makeInput({ hourly: reading({ direction: 'alcista' }) }), defaultGridHourlyConfig, risk).status).toBe('plan');
  });
});

describe('planHourlyGrid: velas y lectura de 1h', () => {
  it('la vela de la decisión entra en el rango (si no, el rango sería de 1% y quedaría fuera de ancho)', () => {
    // Solo la última vela llega a 100.000 y 102.000; las demás van de 100.500 a 101.500.
    const candles1h = makeBars(24, 100_000, 102_000, { [-10]: { low: 100_500 }, [-9]: { high: 101_500 }, [-1]: { low: 100_000, high: 102_000, close: 101_000 } });
    const p = plan(makeInput({ candles1h }));
    expect([p.lowerPrice, p.upperPrice]).toEqual([100_000, 102_000]);
  });

  it('la primera vela de la ventana entra; la anterior a la ventana no', () => {
    // Piso en la 24.ª desde el final (índice 0 de 24): cuenta. En la 25.ª (con 25 velas, índice 0): no cuenta.
    const inside = makeBars(24, 100_000, 102_000, { [-10]: { low: 100_500 }, [0]: { low: 100_000 } });
    expect(plan(makeInput({ candles1h: inside })).lowerPrice).toBe(100_000);
    const outside = makeBars(25, 100_000, 102_000, { [-10]: { low: 100_300 }, [0]: { low: 90_000 } });
    expect(plan(makeInput({ candles1h: outside })).lowerPrice).toBe(100_300);
  });

  it('con 48 velas cuenta la vela 25.ª desde el final y con 24 no', () => {
    const candles = makeBars(48, 100_000, 102_000, { [-10]: { low: 100_500 }, [-25]: { low: 100_000 } });
    expect(plan(makeInput({ candles1h: candles }), parseGridHourlyConfig({ rangeCandles: 48 })).lowerPrice).toBe(100_000);
    // Con 24 el piso es 100.500 y el ancho (1%) queda fuera.
    expect(planHourlyGrid(makeInput({ candles1h: candles }), defaultGridHourlyConfig, risk)).toEqual({ status: 'no_setup', code: 'range_width_out' });
  });

  it('una lectura de 1h cuyo closedAt difiere de decidedAt da stale_hourly (atrasada y adelantada)', () => {
    for (const closedAt of [DECIDED_AT - HOUR, DECIDED_AT + HOUR, DECIDED_AT - 1, DECIDED_AT + 1]) {
      const result = planHourlyGrid(makeInput({ hourly: reading({ closedAt }) }), defaultGridHourlyConfig, risk);
      expect(result).toMatchObject({ status: 'rejected', code: 'stale_hourly' });
    }
  });

  it('stale_hourly se ve antes que el régimen', () => {
    const result = planHourlyGrid(makeInput({ hourly: reading({ closedAt: DECIDED_AT - HOUR, regime: 'tendencia' }) }), defaultGridHourlyConfig, risk);
    expect(result).toMatchObject({ status: 'rejected', code: 'stale_hourly' });
  });

  it('con menos velas que rangeCandles da insufficient_candles', () => {
    expect(planHourlyGrid(makeInput({ candles1h: makeBars(23, 100_000, 102_000) }), defaultGridHourlyConfig, risk)).toEqual({
      status: 'no_setup',
      code: 'insufficient_candles',
    });
    expect(planHourlyGrid(makeInput({ candles1h: [] }), defaultGridHourlyConfig, risk)).toEqual({ status: 'no_setup', code: 'insufficient_candles' });
    expect(
      planHourlyGrid(makeInput({ candles1h: makeBars(47, 100_000, 102_000) }), parseGridHourlyConfig({ rangeCandles: 48 }), risk),
    ).toEqual({ status: 'no_setup', code: 'insufficient_candles' });
  });

  it('con 30 velas y ventana de 48 hay insuficientes aunque con 24 alcanzaría', () => {
    expect(
      planHourlyGrid(makeInput({ candles1h: makeBars(30, 100_000, 102_000) }), parseGridHourlyConfig({ rangeCandles: 48 }), risk),
    ).toEqual({ status: 'no_setup', code: 'insufficient_candles' });
  });

  it('una vela con hueco da invalid_candles', () => {
    const candles1h = makeBars(25, 100_000, 102_000);
    candles1h.splice(15, 1);
    expect(planHourlyGrid(makeInput({ candles1h }), defaultGridHourlyConfig, risk)).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('velas repetidas o desordenadas dan invalid_candles', () => {
    const repeated = makeBars(24, 100_000, 102_000);
    repeated[12] = { ...(repeated[11] as HourlyGridBar) };
    expect(planHourlyGrid(makeInput({ candles1h: repeated }), defaultGridHourlyConfig, risk)).toMatchObject({ code: 'invalid_candles' });
    const unordered = makeBars(24, 100_000, 102_000).reverse();
    expect(planHourlyGrid(makeInput({ candles1h: unordered }), defaultGridHourlyConfig, risk)).toMatchObject({ code: 'invalid_candles' });
  });

  it('velas desalineadas de la hora dan invalid_candles', () => {
    const shifted = makeBars(24, 100_000, 102_000).map((bar) => ({ ...bar, openTime: bar.openTime + 60_000 }));
    const result = planHourlyGrid(makeInput({ candles1h: shifted, decidedAt: DECIDED_AT + 60_000, hourly: reading({ closedAt: DECIDED_AT + 60_000 }) }), defaultGridHourlyConfig, risk);
    expect(result).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('si la última vela no cierra en decidedAt da invalid_candles', () => {
    const old = makeBars(25, 100_000, 102_000).slice(0, 24); // la última cierra una hora antes de decidedAt
    expect(planHourlyGrid(makeInput({ candles1h: old }), defaultGridHourlyConfig, risk)).toMatchObject({ code: 'invalid_candles' });
    const future = makeBars(24, 100_000, 102_000).map((bar) => ({ ...bar, openTime: bar.openTime + HOUR }));
    expect(planHourlyGrid(makeInput({ candles1h: future }), defaultGridHourlyConfig, risk)).toMatchObject({ code: 'invalid_candles' });
  });

  it.each([
    ['cierre sobre el máximo', { close: 102_500 }],
    ['cierre bajo el mínimo', { close: 100_100, low: 100_200 }],
    ['mínimo cero', { low: 0 }],
    ['mínimo negativo', { low: -5 }],
    ['cierre NaN', { close: Number.NaN }],
    ['máximo infinito', { high: Number.POSITIVE_INFINITY }],
    ['mínimo NaN', { low: Number.NaN }],
  ] as const)('una vela con %s da invalid_candles', (_name, patch) => {
    const candles1h = makeBars(24, 100_000, 102_000, { [-5]: patch });
    expect(planHourlyGrid(makeInput({ candles1h }), defaultGridHourlyConfig, risk)).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('una vela mala fuera de la ventana no importa', () => {
    const candles1h = makeBars(30, 100_000, 102_000, { [0]: { close: Number.NaN, low: -1 } });
    expect(planHourlyGrid(makeInput({ candles1h }), defaultGridHourlyConfig, risk).status).toBe('plan');
  });

  it('un capital inválido da invalid_input', () => {
    for (const capital of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(planHourlyGrid(makeInput({ capital }), defaultGridHourlyConfig, risk)).toMatchObject({ status: 'rejected', code: 'invalid_input' });
    }
  });

  it('filtros inválidos dan invalid_input (aunque no haya velas)', () => {
    const bad: Partial<SymbolFilters>[] = [
      { tickSize: 0 },
      { stepSize: -1 },
      { minQty: Number.NaN },
      { minNotional: 0 },
      { tickDecimals: -1 },
      { stepDecimals: 1.5 },
    ];
    for (const patch of bad) {
      const result = planHourlyGrid(makeInput({ filters: { ...BTC, ...patch }, candles1h: [] }), defaultGridHourlyConfig, risk);
      expect(result).toMatchObject({ status: 'rejected', code: 'invalid_input' });
    }
  });
});

describe('planHourlyGrid: cantidad por orden', () => {
  it('la cantidad es el mínimo del filtro redondeado hacia arriba al paso: ceil(100 / 30000 = 0,00333) = 0,004', () => {
    // 30000–30600: 2%, 4 grillas de 150. Nocional = 0,004 × (30000 + 30150 + 30300 + 30450) = 483,6.
    const p = plan(makeInput({ candles1h: makeBars(24, 30_000, 30_600) }));
    expect(p.quantityPerGrid).toBe(0.004);
    expect(p.notional).toBeCloseTo(483.6, 6);
  });

  it('un múltiplo exacto del paso no sube un paso de más: 100 / 50000 = 0,002', () => {
    const p = plan(makeInput({ candles1h: makeBars(24, 50_000, 51_000) }));
    expect(p.quantityPerGrid).toBe(0.002);
  });

  it('si minQty es mayor que el nocional mínimo, manda minQty', () => {
    const p = plan(makeInput({ filters: { ...BTC, minQty: 0.01 } }));
    expect(p.quantityPerGrid).toBe(0.01);
    expect(p.notional).toBeCloseTo(4_030, 6);
  });

  it('el mínimo se mide contra el piso, no contra el techo ni el cierre', () => {
    // minNotional 101.000 / piso 100.000 = 1,01 → 1,01 con paso 0,001; contra el techo habría salido 0,99…
    const p = plan(makeInput({ filters: { ...BTC, minNotional: 101_000 }, capital: 1_000_000 }));
    expect(p.quantityPerGrid).toBe(1.01);
  });
});

describe('planHourlyGrid: apalancamiento', () => {
  /** Par barato con una sola cantidad de grillas posible (N = 2): niveles 100 y 102, nocional 202. */
  const oneGrid = parseGridHourlyConfig({ minGrids: 2, maxGrids: 2 });
  const cheap = (capital: number, extra: Partial<HourlyGridInput> = {}): HourlyGridInput =>
    makeInput({ candles1h: makeBars(24, 100, 104), capital, filters: CHEAP, hourly: reading({ close: 102 }), ...extra });

  it('nocional ÷ capital = 4 da 4x y 4,008 da 5x (siempre hacia arriba)', () => {
    expect(plan(cheap(50.5), oneGrid).notional).toBe(202);
    expect(plan(cheap(50.5), oneGrid).leverage).toBe(4);
    expect(plan(cheap(50.4), oneGrid).leverage).toBe(5);
    expect(plan(cheap(50.37), oneGrid).leverage).toBe(5); // 202 / 50,37 = 4,01
  });

  it('nocional ÷ capital = 5 exacto da 5x y pasa; apenas más (5,001) se rechaza con max_leverage', () => {
    expect(plan(cheap(40.4), oneGrid).leverage).toBe(5);
    const over = planHourlyGrid(cheap(40.39), oneGrid, risk);
    expect(over).toMatchObject({ status: 'rejected', code: 'max_leverage' });
  });

  it('con 5,01 de relación se prueba con una grilla menos', () => {
    // N = 3 (niveles 100; 101,33; 102,67 → nocional 304) con capital 50: 6,08 → 7x, rechazado; N = 2 → 4,04 → 5x.
    const result = plan(cheap(50), parseGridHourlyConfig({ minGrids: 2, maxGrids: 3 }));
    expect(result.grids).toBe(2);
    expect(result.leverage).toBe(5);
    expect(result.notional).toBe(202);
  });

  it('empieza por la máxima cantidad de grillas y se queda con la primera que pasa', () => {
    // Capital 100 con tope 9: N = 9 → nocional 9 × ~102 = 918 (10x); … la primera con 5x o menos es N = 4 (406 → 5x).
    const result = plan(cheap(100), parseGridHourlyConfig({ minGrids: 2, maxGrids: 9 }));
    expect(result.grids).toBe(4);
    expect(result.notional).toBe(406);
    expect(result.leverage).toBe(5);
  });

  it('con BTC cerca de 130.000 y 100 USDT sale max_leverage', () => {
    // 130000–133000 (2,3%): hasta 5 grillas; con 0,001 BTC por orden el nocional es ≥ 524 (N = 4) → 6x contra 100 USDT.
    const input = makeInput({ candles1h: makeBars(24, 130_000, 133_000), capital: 100, hourly: reading({ close: 131_500 }) });
    const result = planHourlyGrid(input, defaultGridHourlyConfig, risk);
    expect(result).toMatchObject({ status: 'rejected', code: 'max_leverage' });
    if (result.status === 'rejected') expect(result.reason).toMatch(/6x/);
  });

  it('el tope sale del riesgo recibido: con maxLeverage 1 un nocional de 403 sobre 300 USDT se rechaza', () => {
    const strict = parseRiskConfig({ maxLeverage: 1 });
    expect(planHourlyGrid(makeInput({ capital: 300 }), defaultGridHourlyConfig, strict)).toMatchObject({ code: 'max_leverage' });
    expect(plan(makeInput({ capital: 403 }), defaultGridHourlyConfig, strict).leverage).toBe(1);
  });

  it('el apalancamiento se mide contra el capital del grid (capitalFraction), no contra todo el capital', () => {
    const half = parseGridHourlyConfig({ minGrids: 2, maxGrids: 2, capitalFraction: 0.5 });
    expect(plan(cheap(80.8), half).leverage).toBe(5); // capital del grid 40,4
    expect(planHourlyGrid(cheap(80.78), half, risk)).toMatchObject({ code: 'max_leverage' });
  });

  it('el apalancamiento no baja de 1x aunque sobre capital', () => {
    expect(plan(makeInput({ capital: 1_000_000 })).leverage).toBe(1);
  });
});

describe('planHourlyGrid: último motivo de rechazo', () => {
  // Con minProfitToFeeRatio 50 (umbral 1% de ganancia neta por grilla en el techo) y rango 100–104 del par barato:
  // N = 9..4 dan low_profit (paso < 1,07); N = 3 y N = 2 pasan la rentabilidad pero no el apalancamiento con capital 30 (10,1x y 6,7x).
  const strictProfit = (minGrids: number) => parseGridHourlyConfig({ minProfitToFeeRatio: 50, minGrids });
  const cheap = makeInput({ candles1h: makeBars(24, 100, 104), capital: 30, filters: CHEAP, hourly: reading({ close: 102 }) });

  it('si la última cantidad probada falla por rentabilidad, el motivo es low_profit (de la última N)', () => {
    const result = planHourlyGrid(cheap, strictProfit(4), risk);
    expect(result).toMatchObject({ status: 'rejected', code: 'low_profit' });
    if (result.status === 'rejected') expect(result.reason).toMatch(/Con 4 grillas/);
  });

  it('si la última cantidad probada falla por apalancamiento, el motivo es max_leverage (de la última N), no el de las primeras', () => {
    const result = planHourlyGrid(cheap, strictProfit(2), risk);
    expect(result).toMatchObject({ status: 'rejected', code: 'max_leverage' });
    if (result.status === 'rejected') expect(result.reason).toMatch(/Con 2 grillas/);
  });

  it('un tick grueso que junta los niveles da range_too_narrow al redondear', () => {
    // Tick 1 sobre 100–104: con 9 grillas los niveles redondeados quedan a 0 o 1 de distancia (< 0,40% × 104 = 0,416).
    const coarse: SymbolFilters = { ...CHEAP, tickSize: 1, tickDecimals: 0 };
    const result = planHourlyGrid(
      makeInput({ candles1h: makeBars(24, 100, 104), capital: 1_000, filters: coarse, hourly: reading({ close: 102 }) }),
      parseGridHourlyConfig({ minGrids: 9, maxGrids: 9 }),
      risk,
    );
    expect(result).toMatchObject({ status: 'rejected', code: 'range_too_narrow' });
    if (result.status === 'rejected') expect(result.reason).toMatch(/Con 9 grillas/);
  });
});

describe('planHourlyGrid: niveles', () => {
  it.each([2, 3, 4])('con N = %s coinciden con roundedLevels del Grid de 4h para el mismo piso, techo y N', (n) => {
    const config = parseGridHourlyConfig({ minGrids: Math.min(n, 4), maxGrids: n });
    const p = plan(makeInput({ capital: 100_000 }), config);
    expect(p.grids).toBe(n);
    expect(p.levels).toEqual(roundedLevels(100_000, (102_000 - 100_000) / n, n, BTC));
    expect(p.levels).toHaveLength(n + 1);
  });

  it('con 3 grillas los niveles se redondean al tick (resueltos a mano)', () => {
    // Paso 666,666…: 100000; 100666,67 → 100666,7; 101333,33 → 101333,3; 102000.
    const p = plan(makeInput(), parseGridHourlyConfig({ minGrids: 3, maxGrids: 3 }));
    expect(p.levels).toEqual([100_000, 100_666.7, 101_333.3, 102_000]);
    expect(p.notional).toBeCloseTo(0.001 * (100_000 + 100_666.7 + 101_333.3), 6);
  });

  it('el primer nivel es el piso y el último el techo', () => {
    const p = plan(makeInput({ candles1h: makeBars(24, 100_000, 106_000), capital: 10_000 }));
    expect(p.levels[0]).toBe(p.lowerPrice);
    expect(p.levels.at(-1)).toBe(p.upperPrice);
  });
});

describe('planHourlyGrid: pérdida máxima del peor caso', () => {
  it('maxLossUsdt = riesgo + (taker + deslizamiento) × nocional, resuelto a mano', () => {
    // 15 + (0,0005 + 0,0005) × 403 = 15,403.
    expect(plan(makeInput()).maxLossUsdt).toBeCloseTo(15.403, 9);
  });

  it('usa las tasas del riesgo recibido', () => {
    const custom = parseRiskConfig({ takerFeeRate: 0.001, slippageRate: 0.002 });
    // 15 + 0,003 × 403 = 16,209.
    expect(plan(makeInput(), defaultGridHourlyConfig, custom).maxLossUsdt).toBeCloseTo(16.209, 9);
  });

  it('con tasas en cero la pérdida máxima es el stop', () => {
    const free = parseRiskConfig({ takerFeeRate: 0, slippageRate: 0 });
    expect(plan(makeInput(), defaultGridHourlyConfig, free).maxLossUsdt).toBeCloseTo(15, 9);
  });

  it('el riesgo (1R) sigue a stopLossPct y la pérdida máxima también', () => {
    const p = plan(makeInput(), parseGridHourlyConfig({ stopLossPct: 0.02 }));
    expect(p.riskUsdt).toBeCloseTo(20, 9);
    expect(p.stopLossUsdt).toBeCloseTo(-20, 9);
    expect(p.maxLossUsdt).toBeCloseTo(20.403, 9);
  });
});

describe('planHourlyGrid: pureza', () => {
  it('no modifica las velas ni la entrada y da el mismo resultado dos veces', () => {
    const input = makeInput();
    const before = JSON.stringify(input);
    const first = planHourlyGrid(input, defaultGridHourlyConfig, risk);
    const second = planHourlyGrid(input, defaultGridHourlyConfig, risk);
    expect(JSON.stringify(input)).toBe(before);
    expect(second).toEqual(first);
  });
});
