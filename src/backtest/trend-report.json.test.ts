// Prueba el informe de la tendencia de 1h (TB-43, parte 7) con una corrida real del motor sobre un escenario sintético chico: el JSON
// (versión, tipo, contexto de cada operación, última vela de 5m, curva diaria), que el informe no muta sus entradas, que el reprecio maker
// conserva el riesgo y el funding (largo y corto, a mano) y que cada condición del veredicto, fallando sola, da lo que dice la hipótesis de TB-40.
import { describe, expect, it } from 'vitest';
import { defaultValidationConfig } from '../config/validation.js';
import { candles5mFromLegs, M5_MS, mixedLegs, T0, scenarioData, trendSpec } from '../../tests/helpers/intraday-scenarios.js';
import { runTrendBacktest, type TrendTrade } from './intraday-engine.js';
import { buildTrendReport, makerRepricing, trendReportJson, trendVerdict, type TrendReportConfig, type TrendReportInput, type TrendStats } from './trend-report.js';

const config: TrendReportConfig = {
  validation: defaultValidationConfig,
  minTradesForSignificance: 30,
  minTradesForApproval: 100,
  maxDrawdownForApproval: 0.3,
  minProfitFactor: 1.3,
  optimizationFraction: 0.7,
};

function scenarioInput(): TrendReportInput {
  const data = scenarioData(candles5mFromLegs(mixedLegs));
  const spec = trendSpec(data, { risk: { maxConsecutiveLossesPerDay: 99 } });
  const base = runTrendBacktest(data, spec);
  const costsX2 = runTrendBacktest(data, { ...spec, costs: { makerFeeRate: spec.costs.makerFeeRate * 2, takerFeeRate: spec.costs.takerFeeRate * 2, slippageRate: spec.costs.slippageRate * 2 } });
  return {
    base,
    costsX2,
    costs: spec.costs,
    initialCapital: spec.initialCapital,
    // El informe parte el período en optimización y validación (cada tramo de al menos 1 día): se informa desde T0, no desde la corrida.
    period: { from: T0, to: spec.period.to },
    config,
    data,
    stop: 'atr',
    variants: { grid: 0, dca: 0, trend: 1 },
    createdAt: Date.UTC(2024, 0, 7, 12, 0, 0),
    command: 'pnpm backtest --strategy trend',
    configs: { trend: spec.configs.trend },
  };
}

/** Forma del JSON que estas pruebas leen. */
interface ReportJson {
  schemaVersion: number;
  kind: string;
  symbol: string;
  stop: string;
  createdAt: string;
  period: { from: string; to: string; lastCandle5m: string | null; validationCut: string };
  trades: TrendTrade[];
  equityDaily: { t: string; equity: number }[];
  verdict: { result: string };
}

describe('trendReportJson', () => {
  const input = scenarioInput();
  const json = trendReportJson(input) as unknown as ReportJson;

  it('el escenario da operaciones reales (si no, el resto no probaría nada)', () => {
    expect(input.base.trades.length).toBeGreaterThanOrEqual(2);
  });

  it('trae la versión del formato y el tipo', () => {
    expect(json.schemaVersion).toBe(1);
    expect(json.kind).toBe('trend');
    expect(json.symbol).toBe('BTCUSDT');
    expect(json.stop).toBe('atr');
    expect(json.createdAt).toBe('2024-01-07T12:00:00.000Z');
  });

  it('period.lastCandle5m es el cierre de la última vela de 5m (T0 + 1.576 velas), y from/to en ISO UTC', () => {
    // 1.200 velas de historia + 376 del escenario = 1.576 velas de 5m = 131 h 20 min desde el 1 de enero de 2024.
    expect(json.period.lastCandle5m).toBe('2024-01-06T11:20:00.000Z');
    expect(json.period.from).toBe('2024-01-01T00:00:00.000Z');
    expect(json.period.to).toBe('2024-01-06T11:20:00.000Z');
    expect(json.period.validationCut > json.period.from && json.period.validationCut < json.period.to).toBe(true);
    expect(new Date(json.period.lastCandle5m ?? '').getTime()).toBe(input.data.candles5m.at(-1)!.openTime + M5_MS);
  });

  it('trades trae cada operación de la corrida normal con su contexto completo', () => {
    expect(json.trades).toHaveLength(input.base.trades.length);
    for (const t of json.trades) {
      expect(t.strategy).toBe('trend');
      expect(typeof t.context.inSchedule).toBe('boolean');
      expect(t.context.asuncion.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isFinite(t.context.adx1h)).toBe(true);
      expect(Number.isFinite(t.context.rsi)).toBe(true);
      expect(Number.isFinite(t.context.stopPct)).toBe(true);
      expect(Number.isFinite(t.context.durationMinutes)).toBe(true);
    }
  });

  it('equityDaily: un punto por día UTC, en orden, con el último patrimonio de ese día', () => {
    const daily = json.equityDaily;
    // La curva del motor empieza con la corrida (5 de enero 04:00) y termina el 6 a las 11:20: dos días UTC.
    expect(daily.map((p) => p.t.slice(0, 10))).toEqual(['2024-01-05', '2024-01-06']);
    const lastOf = (day: string): number | undefined => input.base.equity.filter((p) => new Date(p.t).toISOString().startsWith(day)).at(-1)?.equityUsdt;
    expect(daily[0]?.equity).toBe(lastOf('2024-01-05'));
    expect(daily[1]?.equity).toBe(lastOf('2024-01-06'));
    expect(daily.every((p) => Number.isFinite(p.equity) && p.equity > 0)).toBe(true);
    // El último punto del día 6 es de antes del fin de los datos.
    expect(Date.parse(daily[1]!.t)).toBeLessThanOrEqual(Date.parse(json.period.lastCandle5m ?? ''));
  });

  it('sin velas de 5m, lastCandle5m es null', () => {
    const empty = trendReportJson({ ...input, data: { ...input.data, candles5m: [] } }) as unknown as ReportJson;
    expect(empty.period.lastCandle5m).toBeNull();
  });

  it('el JSON se puede serializar y volver a leer sin perder las operaciones', () => {
    const back = JSON.parse(JSON.stringify(json)) as unknown as ReportJson;
    expect(back.trades).toHaveLength(json.trades.length);
    expect(back.verdict.result).toBe(json.verdict.result);
  });
});

describe('no muta las entradas', () => {
  it('buildTrendReport y trendReportJson dejan input intacto', () => {
    const input = scenarioInput();
    const before = JSON.stringify(input);
    buildTrendReport(input);
    trendReportJson(input);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('trendVerdict deja total y config intactos', () => {
    const total = passing();
    const before = JSON.stringify({ total, config });
    trendVerdict(total, config);
    expect(JSON.stringify({ total, config })).toBe(before);
  });
});

describe('makerRepricing: riesgo y funding', () => {
  const costs = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 };
  const base = input0();

  function input0(): TrendTrade {
    const t = scenarioInput().base.trades[0]!;
    return t;
  }

  it('largo con funding pagado (−0,4): conserva riesgo y funding; el neto sale a mano', () => {
    // entrada taker 100,05 × 10 × 0,0005 = 0,500250; salida por stop 94 × 10 × 0,0005 = 0,47 → comisiones originales 0,97025.
    const original: TrendTrade = { ...base, side: 'long', signalClose: 100, entryPrice: 100.05, quantity: 10, exitReason: 'stop', exitPrice: 94, riskUsdt: 5, fundingUsdt: -0.4, feesUsdt: 0.97025 };
    const m = makerRepricing(original, costs);
    // bruto (94 − 100) × 10 = −60; comisiones 100 × 10 × 0,0002 = 0,2 + 0,47 = 0,67; neto −60 − 0,67 − 0,4 = −61,07.
    expect(m.riskUsdt).toBe(5);
    expect(m.fundingUsdt).toBe(-0.4);
    expect(m.netPnlUsdt).toBeCloseTo(-61.07, 10);
    expect(m.rMultiple).toBeCloseTo(-12.214, 10);
  });

  it('corto con funding cobrado (+0,25) y salida por objetivo: neto a mano', () => {
    const original: TrendTrade = { ...base, side: 'short', signalClose: 100, entryPrice: 99.95, quantity: 4, exitReason: 'take_profit', exitPrice: 95.0475, takeProfitPrice: 95, riskUsdt: 2, fundingUsdt: 0.25, feesUsdt: 0.4 };
    const m = makerRepricing(original, costs);
    // bruto (100 − 95) × 4 = 20; comisiones 100 × 4 × 0,0002 + 95 × 4 × 0,0002 = 0,08 + 0,076 = 0,156; neto 20 − 0,156 + 0,25 = 20,094.
    expect(m.riskUsdt).toBe(2);
    expect(m.fundingUsdt).toBe(0.25);
    expect(m.netPnlUsdt).toBeCloseTo(20.094, 10);
    expect(m.rMultiple).toBeCloseTo(10.047, 10);
  });

  it('no modifica la operación original', () => {
    const original: TrendTrade = { ...base, fundingUsdt: 0.1 };
    const before = JSON.stringify(original);
    makerRepricing(original, costs);
    expect(JSON.stringify(original)).toBe(before);
  });
});

function passing(): TrendStats {
  return {
    n: 150,
    winRate: 0.5,
    expectancyUsdt: 1,
    expectancyR: 0.3,
    profitFactor: 1.5,
    profitFactorR: 1.5,
    maxDrawdownPct: 0.2,
    maxDrawdownUsdt: 20,
    longestLosingStreak: 4,
    netPnlUsdt: 150,
    feesUsdt: 10,
    fundingUsdt: 0,
    significance: { n: 150, mean: 0.3, t: 3.5, conclusive: true, tradesNeeded: 120 },
  };
}

describe('veredicto contra la hipótesis de TB-40 (cada condición sola)', () => {
  const verdict = (over: Partial<TrendStats>) => trendVerdict({ ...passing(), ...over }, config);

  it('todas cumplidas: aprobada', () => {
    expect(verdict({}).result).toBe('aprobada');
  });

  it('solo falla la expectativa en 0: no aprobada (no es negativa, no se descarta)', () => {
    expect(verdict({ expectancyR: 0 })).toMatchObject({ result: 'no aprobada', failing: ['expectancy'] });
  });

  it('expectativa negativa: descartada', () => {
    expect(verdict({ expectancyR: -0.01 }).result).toBe('descartada');
  });

  it('solo falla el profit factor: no aprobada', () => {
    expect(verdict({ profitFactor: 1.29 })).toMatchObject({ result: 'no aprobada', failing: ['profitFactor'] });
  });

  it('solo falla la significancia (t = 3 no supera el umbral): no concluyente, no "casi aprobada"', () => {
    expect(verdict({ significance: { n: 150, mean: 0.3, t: 3, conclusive: false, tradesNeeded: 120 } })).toMatchObject({ result: 'no concluyente', failing: ['significance'] });
  });

  it('solo falla la significancia por operaciones necesarias (n < necesarias): no concluyente', () => {
    expect(verdict({ significance: { n: 150, mean: 0.3, t: 3.5, conclusive: false, tradesNeeded: 400 } }).result).toBe('no concluyente');
  });

  it('solo faltan operaciones para aprobar (99 de 100): no concluyente', () => {
    expect(verdict({ n: 99 })).toMatchObject({ result: 'no concluyente', failing: ['trades'] });
    expect(verdict({ n: 100 }).result).toBe('aprobada');
  });

  it('solo falla el drawdown (30% exacto): no aprobada', () => {
    expect(verdict({ maxDrawdownPct: 0.3 })).toMatchObject({ result: 'no aprobada', failing: ['drawdown'] });
  });

  it('sin operaciones (n 0, PF null): el PF no pasa y no es aprobada', () => {
    const v = verdict({ n: 0, profitFactor: null, expectancyR: 0, significance: { n: 0, mean: 0, t: null, conclusive: false, tradesNeeded: null } });
    expect(v.result).not.toBe('aprobada');
    expect(v.failing).toContain('profitFactor');
  });
});
