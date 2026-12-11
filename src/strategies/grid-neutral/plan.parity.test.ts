// Línea base de paridad de `planGridNeutral` (TB-44, parte 1): una grilla de entradas (capital, ancho del rango, filtros del par, funding,
// configuración, régimen y velas inválidas) da exactamente el mismo plan o rechazo que el código de antes de extraer `levels.ts` (parte 2).
// Pasa por cada código de rechazo y por planes de 4 a 50 grillas. La línea base (tests/fixtures/grid4h-plan-baseline.json) se generó con
// el código de `main` (PLAN_BASELINE_DUMP=<ruta>); acá se compara campo por campo. Sin red ni reloj.
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseGridConfig, type GridConfig } from '../../config/grid.js';
import { defaultRiskConfig } from '../../config/risk.js';
import type { SymbolFilters } from '../../exchange/types.js';
import type { HlcBar } from '../../indicators/index.js';
import type { RegimeReading } from '../../regime/detector.js';
import { planGridNeutral, type GridPlanInput, type GridPlanResult } from './plan.js';

const BASELINE_PATH = new URL('../../../tests/fixtures/grid4h-plan-baseline.json', import.meta.url);

const filtersOf = (symbol: string, tick: number, tickDecimals: number, step: number, stepDecimals: number, minNotional: number): SymbolFilters => ({
  symbol,
  tickSize: tick,
  tickDecimals,
  stepSize: step,
  stepDecimals,
  minQty: step,
  minNotional,
});
const FILTERS: Record<string, SymbolFilters> = {
  sol: filtersOf('SOLUSDT', 0.01, 2, 0.01, 2, 5),
  btc: filtersOf('BTCUSDT', 0.1, 1, 0.001, 3, 100),
  eth: filtersOf('ETHUSDT', 0.01, 2, 0.001, 3, 20),
  coarse: filtersOf('XRPUSDT', 0.5, 1, 1, 0, 5),
};
/** Precio medio de cada par para armar el rango. */
const MID: Record<string, number> = { sol: 150, btc: 60_000, eth: 3_000, coarse: 150 };

const lateral: RegimeReading = { raw: 'lateral', confirmed: 'lateral', values: { close: 150, emaFast: 150, emaSlow: 150, adx: 15, bbWidth: 0.02, bbWidthMedian: 0.03 } };
const trending: RegimeReading = { raw: 'tendencia_alcista', confirmed: 'tendencia_alcista', values: { close: 150, emaFast: 155, emaSlow: 150, adx: 31, bbWidth: 0.05, bbWidthMedian: 0.03 } };

/** `count` velas iguales alrededor de `mid` con un rango de `width` (fracción del medio): el ATR es el ancho de la vela. */
function bars(count: number, mid: number, width: number, candleFraction = 1): HlcBar[] {
  const half = (mid * width) / 2;
  const candleHalf = half * candleFraction;
  return Array.from({ length: count }, (_, i) => {
    // La primera y la última vela tocan los extremos; las demás se quedan en el medio con vela chica.
    const extreme = i === count - 2 ? half : i === count - 1 ? candleHalf : candleHalf;
    return { high: mid + extreme, low: mid - extreme, close: mid };
  });
}

interface Case {
  name: string;
  input: GridPlanInput;
}

function cases(): Case[] {
  const out: Case[] = [];
  const widths = [0.01, 0.02, 0.04, 0.08, 0.15, 0.25, 0.5];
  const capitals = [3, 20, 50, 200, 1_000, 10_000, 200_000];
  const fundings = [0, 0.0001, -0.0004];
  for (const key of Object.keys(FILTERS)) {
    for (const width of widths) {
      for (const capital of capitals) {
        const funding = fundings[(widths.indexOf(width) + capitals.indexOf(capital)) % fundings.length] as number;
        out.push({
          name: `${key}|w${width}|c${capital}|f${funding}`,
          input: { capital, candles: bars(60, MID[key] as number, width, 0.3), regime: lateral, funding: { lastFundingRate: funding }, filters: FILTERS[key] as SymbolFilters },
        });
      }
    }
  }
  // Rechazos de la entrada y del mercado.
  const base = (over: Partial<GridPlanInput>): GridPlanInput => ({ capital: 50, candles: bars(60, 150, 0.1, 0.3), regime: lateral, funding: { lastFundingRate: 0.0001 }, filters: FILTERS.sol as SymbolFilters, ...over });
  out.push({ name: 'invalid|capital0', input: base({ capital: 0 }) });
  out.push({ name: 'invalid|capitalNaN', input: base({ capital: Number.NaN }) });
  out.push({ name: 'invalid|fundingNaN', input: base({ funding: { lastFundingRate: Number.NaN } }) });
  out.push({ name: 'invalid|brokenCandle', input: base({ candles: [...bars(59, 150, 0.1, 0.3), { high: 150, low: 151, close: 150 }] }) });
  out.push({ name: 'not_lateral', input: base({ regime: trending }) });
  out.push({ name: 'funding_extreme|pos', input: base({ funding: { lastFundingRate: 0.0005 } }) });
  out.push({ name: 'funding_extreme|neg', input: base({ funding: { lastFundingRate: -0.0009 } }) });
  out.push({ name: 'insufficient_candles|39', input: base({ candles: bars(39, 150, 0.1, 0.3) }) });
  out.push({ name: 'insufficient_candles|0', input: base({ candles: [] }) });
  out.push({ name: 'edge|exactly40', input: base({ candles: bars(40, 150, 0.1, 0.3) }) });
  // Con más velas que `rangeCandles` solo cuentan las últimas para el rango (las viejas fuera del rango).
  out.push({ name: 'longHistory', input: base({ candles: [...bars(30, 150, 0.6, 0.3), ...bars(60, 150, 0.1, 0.3)] }) });
  // Configuraciones distintas.
  const configs: Record<string, GridConfig> = {
    spacing002: parseGridConfig({ minGridSpacing: 0.002 }),
    spacing01: parseGridConfig({ minGridSpacing: 0.01 }),
    maxGrids12: parseGridConfig({ maxGrids: 12 }),
    minGrids8: parseGridConfig({ minGrids: 8 }),
    range30: parseGridConfig({ rangeCandles: 30 }),
    stop2: parseGridConfig({ stopAtrMultiple: 2 }),
    budget1: parseGridConfig({ worstCaseLossBudget: 0.01 }),
    fee: parseGridConfig({ makerFeeRate: 0.0006, minProfitToFeeRatio: 3 }),
    lowProfit: parseGridConfig({ makerFeeRate: 0.005 }),
    lowProfitRatio: parseGridConfig({ minGridSpacing: 0.002, minProfitToFeeRatio: 8 }),
    fundingTight: parseGridConfig({ maxAbsFundingRate: 0.0001 }),
  };
  for (const [name, config] of Object.entries(configs)) {
    for (const [width, capital] of [[0.05, 50], [0.12, 500], [0.3, 5_000], [0.02, 100], [0.04, 300], [0.06, 1_000]] as const) {
      out.push({ name: `config|${name}|w${width}|c${capital}`, input: base({ config, capital, candles: bars(60, 150, width, 0.3) }) });
    }
  }
  // Riesgo propio: apalancamiento máximo bajo y colchón de liquidación grande.
  out.push({ name: 'risk|lev1', input: base({ capital: 20, riskConfig: { ...defaultRiskConfig, maxLeverage: 1 } }) });
  out.push({ name: 'risk|liqRatio50', input: base({ capital: 200, riskConfig: { ...defaultRiskConfig, minLiqToStopRatio: 50 } }) });
  out.push({ name: 'risk|slippage', input: base({ capital: 200, riskConfig: { ...defaultRiskConfig, slippageRate: 0.01 } }) });
  return out;
}

const run = (): Record<string, GridPlanResult> => Object.fromEntries(cases().map((c) => [c.name, planGridNeutral(c.input)]));
const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe('planGridNeutral: paridad con el plan de antes de la parte 2', () => {
  const current = roundTrip(run()) as Record<string, GridPlanResult>;
  const dumpTo = process.env.PLAN_BASELINE_DUMP;
  if (dumpTo !== undefined) writeFileSync(dumpTo, JSON.stringify(current, null, 1));

  it.skipIf(dumpTo !== undefined)('da el mismo plan o rechazo, campo por campo, en cada entrada de la grilla', () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Record<string, unknown>;
    expect(Object.keys(current)).toEqual(Object.keys(baseline));
    for (const name of Object.keys(baseline)) expect(current[name], name).toEqual(baseline[name]);
  });

  it('la grilla cubre cada rechazo y planes de 4 a 50 grillas', () => {
    const results = Object.values(current);
    const codes = new Set(results.flatMap((r) => (r.ok ? [] : [r.code])));
    for (const code of ['invalid_input', 'not_lateral', 'funding_extreme', 'insufficient_candles', 'range_too_narrow', 'min_notional_per_grid', 'low_profit']) {
      expect(codes.has(code as never), code).toBe(true);
    }
    const grids = results.flatMap((r) => (r.ok ? [r.grids] : []));
    expect(Math.min(...grids)).toBe(4);
    expect(Math.max(...grids)).toBe(50);
    expect(grids.length).toBeGreaterThan(40);
  });
});
