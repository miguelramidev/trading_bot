// Línea base de paridad del motor intradía de la tendencia de 1h (TB-44, parte 1): `runTrendBacktest` (variantes A y B, costos normales y ×2)
// y `trendReportJson` (con `createdAt` y `command` fijos) sobre tres escenarios de tests/helpers/intraday-scenarios.ts (con funding cada 8 h,
// con un hueco de 5m dentro de una operación y con una señal descartada por `max_open_bots`) dan exactamente lo mismo que antes de partir el
// motor en un núcleo (parte 3). La línea base (tests/fixtures/trend-intraday-baseline.json) se generó con el código de `main`
// (BASELINE_DUMP=<ruta>); acá se compara campo por campo. Sin red ni reloj.
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultValidationConfig } from '../config/validation.js';
import {
  SYMBOL,
  T0,
  candles5mFromLegs,
  fastTrend,
  mixedLegs,
  occupiedLegs,
  rawScenario,
  scenarioData,
  trendSpec,
} from '../../tests/helpers/intraday-scenarios.js';
import { assembleIntradayData, type IntradayData } from './intraday-data.js';
import { runTrendBacktest, type TrendRunResult } from './intraday-engine.js';
import { trendReportJson, type TrendReportConfig } from './trend-report.js';

const BASELINE_PATH = new URL('../../tests/fixtures/trend-intraday-baseline.json', import.meta.url);

const reportConfig: TrendReportConfig = {
  validation: defaultValidationConfig,
  minTradesForSignificance: 30,
  minTradesForApproval: 100,
  maxDrawdownForApproval: 0.3,
  minProfitFactor: 1.3,
  optimizationFraction: 0.7,
};

/** Hueco de 5m: falta la vela de las 09:00 UTC del 5 de enero de 2024, con la primera operación abierta (entra 08:00, sale 10:10). */
const GAP_OPEN_TIME = Date.UTC(2024, 0, 5, 9, 0);

function withGap(): IntradayData {
  const raw = rawScenario(candles5mFromLegs(mixedLegs));
  return assembleIntradayData(SYMBOL, { ...raw, candles5m: raw.candles5m.filter((c) => c.openTime !== GAP_OPEN_TIME) });
}

const DATA: Record<string, () => IntradayData> = {
  mixedWithFunding: () => scenarioData(candles5mFromLegs(mixedLegs)),
  gapInTrade: withGap,
  occupied: () => scenarioData(candles5mFromLegs(occupiedLegs)),
};

function runScenario(data: IntradayData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const stop of ['atr', 'swing'] as const) {
    const spec = trendSpec(data, { trend: fastTrend(stop), risk: { maxConsecutiveLossesPerDay: 99 } });
    const costsX2 = { makerFeeRate: spec.costs.makerFeeRate * 2, takerFeeRate: spec.costs.takerFeeRate * 2, slippageRate: spec.costs.slippageRate * 2 };
    const base = runTrendBacktest(data, spec);
    const doubled = runTrendBacktest(data, { ...spec, costs: costsX2 });
    out[stop] = {
      base,
      costsX2: doubled,
      reportJson: trendReportJson({
        base,
        costsX2: doubled,
        costs: spec.costs,
        initialCapital: spec.initialCapital,
        period: { from: T0, to: spec.period.to },
        config: reportConfig,
        data,
        stop,
        variants: { grid: 0, dca: 0, trend: 1 },
        createdAt: Date.UTC(2024, 0, 7, 12, 0, 0),
        command: 'pnpm backtest --strategy trend',
        configs: { trend: spec.configs.trend },
      }),
    };
  }
  return out;
}

const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const scenarios = (): Record<string, unknown> => Object.fromEntries(Object.entries(DATA).map(([name, build]) => [name, runScenario(build())]));

describe('motor intradía de la tendencia: paridad con el de antes de la parte 3', () => {
  const current = roundTrip(scenarios()) as Record<string, Record<string, { base: TrendRunResult; costsX2: TrendRunResult; reportJson: unknown }>>;
  const dumpTo = process.env.BASELINE_DUMP;
  if (dumpTo !== undefined) writeFileSync(dumpTo, JSON.stringify(current, null, 1));

  it.skipIf(dumpTo !== undefined)('da las mismas operaciones, señales, patrimonio, notas e informe JSON en cada escenario y variante', () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Record<string, Record<string, Record<string, unknown>>>;
    expect(Object.keys(current)).toEqual(Object.keys(baseline));
    for (const name of Object.keys(baseline)) {
      expect(Object.keys(current[name] ?? {})).toEqual(Object.keys(baseline[name] ?? {}));
      for (const stop of Object.keys(baseline[name] ?? {})) {
        const now = current[name]?.[stop] as Record<string, unknown>;
        const before = (baseline[name] as Record<string, Record<string, unknown>>)[stop] as Record<string, unknown>;
        for (const part of ['base', 'costsX2', 'reportJson']) expect(now[part], `${name}/${stop}/${part}`).toEqual(before[part]);
      }
    }
  });

  it('los escenarios operan de verdad: operaciones en cada variante, funding, hueco de 5m y descarte por operación abierta', () => {
    for (const name of Object.keys(current)) {
      for (const stop of ['atr', 'swing']) {
        const run = current[name]?.[stop];
        expect(run?.base.trades.length, `${name}/${stop}`).toBeGreaterThan(0);
        expect(run?.costsX2.trades.length, `${name}/${stop} x2`).toBeGreaterThan(0);
      }
    }
    const sum = (run: TrendRunResult | undefined): number => (run?.trades ?? []).reduce((total, t) => total + Math.abs(t.fundingUsdt), 0);
    expect(sum(current.mixedWithFunding?.atr?.base)).toBeGreaterThan(0);
    expect(current.gapInTrade?.atr?.base.dataNotes.openTradeGaps5m).toBeGreaterThan(0);
    expect(current.occupied?.atr?.base.signals.some((s) => s.outcome !== 'taken')).toBe(true);
  });
});
