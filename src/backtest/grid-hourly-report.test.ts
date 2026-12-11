// Prueba el informe del grid de 1h (TB-44, parte 9) con valores calculados a mano en escenarios chicos: cómo cerraron los grids (siempre los 4
// motivos), resultado total y promedio en %, el año por cierre (1 de enero 00:00 UTC cuenta en el año nuevo, con el patrimonio al inicio de
// ese año), la duración, los descartes agrupados, cada rama del veredicto y sus bordes, la franja de Asunción en invierno y verano, y el
// tramo de validación (corte a las 00:00 UTC, `openedAt >= corte`).
import { describe, expect, it } from 'vitest';
import { defaultValidationConfig } from '../config/validation.js';
import type { SignalEvent } from '../metrics/index.js';
import { buildGridHourlyContext, type GridHourlyContext } from './grid-hourly-context.js';
import type { HourlyGridClosed } from './grid-hourly-sim.js';
import {
  buildGridHourlyReport,
  gridHourlyRunReport,
  renderGridHourlyReport,
  type GridHourlyReportConfig,
  type GridHourlyReportInput,
} from './grid-hourly-report.js';
import type { GridHourlyRunResult, GridHourlyTrade } from './intraday-grid-hourly.js';
import { intradayVerdict, type IntradayStats } from './intraday-report.js';

const config: GridHourlyReportConfig = {
  validation: defaultValidationConfig,
  minTradesForSignificance: 2,
  minTradesForApproval: 100,
  maxDrawdownForApproval: 0.3,
  minProfitFactor: 1.3,
  optimizationFraction: 0.7,
};
const costs = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 };
const DAY = 86_400_000;
const HOUR = 3_600_000;

const context = (over: Partial<GridHourlyContext> = {}): GridHourlyContext => ({
  asuncion: { date: '2021-01-01', time: '10:00', hour: 10, weekday: 'viernes' },
  inSchedule: true,
  adx1h: 15,
  rangeWindowHours: 24,
  lowerPrice: 100,
  upperPrice: 104,
  rangeWidthPct: 0.04,
  grids: 8,
  levels: [100, 100.5, 101, 101.5, 102, 102.5, 103, 103.5, 104],
  quantityPerGrid: 1,
  notional: 800,
  leverage: 2,
  dailyTrend: 'ninguna',
  atr1h: 0.5,
  atr1hPct: 0.005,
  fundingRateAtDecision: 0.0001,
  fundingUsdt: 0,
  fills: 4,
  cycles: 2,
  durationMinutes: 600,
  durationHours: 10,
  ...over,
});

interface TradeOver extends Partial<Omit<GridHourlyTrade, 'context'>> {
  durationHours?: number;
  ctx?: Partial<GridHourlyContext>;
}

/** Grid con riesgo 1 USDT (el neto coincide con los R) y capital del grid 100, salvo que se indique otra cosa. */
function grid(net: number, closedAt: number, over: TradeOver = {}): GridHourlyTrade {
  const { durationHours = 10, ctx = {}, ...rest } = over;
  return {
    id: `g-${closedAt}-${net}`,
    strategy: 'grid1h',
    symbol: 'BTCUSDT',
    side: 'neutral',
    openedAt: closedAt - durationHours * HOUR,
    closedAt,
    decidedAt: closedAt - durationHours * HOUR - 300_000,
    capitalAtOpen: 1000,
    riskUsdt: 1,
    grossPnlUsdt: net,
    feesUsdt: 0,
    fundingUsdt: 0,
    netPnlUsdt: net,
    exitReason: net > 0 ? 'take_profit' : 'stop',
    taken: true,
    gridCapitalUsdt: 100,
    exitPrice: 102,
    resultPct: net / 100,
    rMultiple: net,
    capitalAfterUsdt: 1000 + net,
    context: context({ durationHours, ...ctx }),
    ...rest,
  };
}

function run(trades: GridHourlyTrade[], over: Partial<GridHourlyRunResult> = {}): GridHourlyRunResult {
  return {
    trades,
    signals: [],
    noSetups: {},
    equity: [],
    finalCapital: 1000,
    stageDrawdownWouldPauseAt: null,
    gapSkips: { '1h': 0, '1h_stale': 0 },
    dataNotes: {
      entriesDropped: 0,
      openOutOfRange: 0,
      openTradeGaps5m: 0,
      openTradeGaps15m: 0,
      fundingMarkFallbacks: 0,
      fundingMarkFromLastCandle: 0,
      fundingSkippedNoPrice: 0,
    },
    ...over,
  };
}

const ev = (t: number, outcome: SignalEvent['outcome'], code?: string): SignalEvent => ({
  t,
  strategy: 'grid1h',
  symbol: 'BTCUSDT',
  outcome,
  ...(code ? { code } : {}),
});

function reportInput(base: GridHourlyRunResult, period = { from: Date.UTC(2021, 0, 1), to: Date.UTC(2021, 0, 11) }): GridHourlyReportInput {
  return {
    base,
    costsX2: run([]),
    costs,
    initialCapital: 1000,
    period,
    config,
    data: { symbol: 'BTCUSDT', candles5m: [], candles15m: [], candles1h: [], candles1d: [], funding: [] },
    rangeWindowHours: 24,
    variants: { grid: 0, dca: 0, grid1h: 1 },
    createdAt: Date.UTC(2024, 0, 7, 12),
    command: 'pnpm backtest',
    configs: {},
  } as unknown as GridHourlyReportInput;
}

// Escenario a mano: 4 grids, uno por cada motivo de cierre, dos en 2021 y uno que cierra el 1 de enero de 2022 a las 00:00 UTC.
const jan1 = Date.UTC(2022, 0, 1);
const g1 = grid(10, Date.UTC(2021, 2, 1), { exitReason: 'take_profit', resultPct: 0.03, durationHours: 10 });
const g2 = grid(-5, Date.UTC(2021, 5, 1), { exitReason: 'stop', resultPct: -0.015, durationHours: 20 });
const g3 = grid(-2, Date.UTC(2021, 8, 1), { exitReason: 'out_of_range', resultPct: -0.006, durationHours: 6 });
const g4 = grid(3, jan1, { exitReason: 'end_of_data', resultPct: 0.01, durationHours: 4 });
const equity = [
  { t: Date.UTC(2021, 2, 1), equityUsdt: 1010 },
  { t: Date.UTC(2021, 5, 1), equityUsdt: 1005 },
  { t: Date.UTC(2021, 8, 1), equityUsdt: 1003 },
  { t: jan1 - HOUR, equityUsdt: 1003 },
  { t: jan1, equityUsdt: 1006 },
  { t: jan1 + 30 * DAY, equityUsdt: 1006 },
];

describe('gridHourlyRunReport: resultados y motivos de salida', () => {
  const report = gridHourlyRunReport(run([g1, g2, g3, g4], { equity, finalCapital: 1006 }), 1000, config);

  it('total: n, aciertos, expectativa, PF y drawdown salen de los números a mano', () => {
    const { total } = report;
    expect(total.n).toBe(4);
    expect(total.winRate).toBeCloseTo(0.5, 12);
    expect(total.netPnlUsdt).toBeCloseTo(6, 12); // 10 − 5 − 2 + 3
    expect(total.expectancyR).toBeCloseTo(1.5, 12); // 6 / 4, con riesgo 1
    expect(total.profitFactor).toBeCloseTo(13 / 7, 12);
    expect(total.maxDrawdownPct).toBeCloseTo(7 / 1010, 12); // pico 1010, piso 1003
    expect(total.maxDrawdownUsdt).toBeCloseTo(7, 12);
  });

  it('byExit trae los cuatro motivos, con 1 cada uno', () => {
    expect(report.total.byExit).toEqual({ take_profit: 1, stop: 1, out_of_range: 1, end_of_data: 1 });
  });

  it('byExit trae los cuatro motivos aunque alguno esté en 0', () => {
    const only = gridHourlyRunReport(run([g1, grid(4, Date.UTC(2021, 3, 1))], { finalCapital: 1014 }), 1000, config);
    expect(only.total.byExit).toEqual({ take_profit: 2, stop: 0, out_of_range: 0, end_of_data: 0 });
  });

  it('un motivo de salida que no es de los cuatro se cuenta igual, sin perder los cuatro', () => {
    const odd = gridHourlyRunReport(run([grid(1, Date.UTC(2021, 3, 1), { exitReason: 'otro' })], { finalCapital: 1001 }), 1000, config);
    expect(odd.total.byExit).toEqual({ take_profit: 0, stop: 0, out_of_range: 0, end_of_data: 0, otro: 1 });
  });

  it('totalReturnPct total = (final − inicial) ÷ inicial', () => {
    expect(report.total.totalReturnPct).toBeCloseTo(0.006, 12); // (1006 − 1000) / 1000
  });

  it('totalReturnPct usa el capital final de la corrida, no la suma de los netos', () => {
    // La corrida dice 1.050 aunque los netos sumen 6: lo que manda es finalCapital.
    const r = gridHourlyRunReport(run([g1, g2, g3, g4], { equity, finalCapital: 1050 }), 1000, config);
    expect(r.total.totalReturnPct).toBeCloseTo(0.05, 12);
  });

  it('avgResultPct es el promedio de resultPct (no el neto ÷ capital inicial)', () => {
    expect(report.total.avgResultPct).toBeCloseTo((0.03 - 0.015 - 0.006 + 0.01) / 4, 12); // 0,00475
  });

  it('avgDurationHours sale de context.durationHours', () => {
    expect(report.total.avgDurationHours).toBeCloseTo(10, 12); // (10 + 20 + 6 + 4) / 4
  });

  it('sin grids, los promedios y el total dan 0 y nada es NaN', () => {
    const empty = gridHourlyRunReport(run([], { finalCapital: 1000 }), 1000, config);
    expect(empty.total.n).toBe(0);
    expect(empty.total.avgResultPct).toBe(0);
    expect(empty.total.avgDurationHours).toBe(0);
    expect(empty.total.totalReturnPct).toBe(0);
    expect(empty.total.byExit).toEqual({ take_profit: 0, stop: 0, out_of_range: 0, end_of_data: 0 });
    expect(empty.byYear).toEqual({});
    expect(Number.isNaN(empty.total.maxDrawdownPct)).toBe(false);
  });

  it('copia finalCapital, notas de datos y huecos de la corrida', () => {
    const r = gridHourlyRunReport(
      run([g1], { finalCapital: 1010, gapSkips: { '1h': 2, '1h_stale': 1 }, stageDrawdownWouldPauseAt: 123 }),
      1000,
      config,
    );
    expect(r.finalCapital).toBe(1010);
    expect(r.gapSkips).toEqual({ '1h': 2, '1h_stale': 1 });
    expect(r.stageDrawdownWouldPauseAt).toBe(123);
  });
});

describe('gridHourlyRunReport: por año', () => {
  const report = gridHourlyRunReport(run([g1, g2, g3, g4], { equity, finalCapital: 1006 }), 1000, config);

  it('el grid que cierra el 1 de enero a las 00:00 UTC cuenta para el año nuevo', () => {
    expect(Object.keys(report.byYear)).toEqual(['2021', '2022']);
    expect(report.byYear['2021']?.n).toBe(3);
    expect(report.byYear['2022']?.n).toBe(1);
    expect(report.byYear['2022']?.byExit).toEqual({ take_profit: 0, stop: 0, out_of_range: 0, end_of_data: 1 });
  });

  it('un grid que cierra un milisegundo antes sigue en el año viejo', () => {
    const r = gridHourlyRunReport(run([grid(3, jan1 - 1)], { finalCapital: 1003 }), 1000, config);
    expect(Object.keys(r.byYear)).toEqual(['2021']);
  });

  it('el % de 2021 es sobre el capital inicial: 3 ÷ 1.000', () => {
    expect(report.byYear['2021']?.totalReturnPct).toBeCloseTo(3 / 1000, 12); // 10 − 5 − 2
    expect(report.byYear['2021']?.avgResultPct).toBeCloseTo((0.03 - 0.015 - 0.006) / 3, 12);
    expect(report.byYear['2021']?.avgDurationHours).toBeCloseTo(12, 12); // (10 + 20 + 6) / 3
  });

  it('el % de 2022 es sobre el patrimonio al inicio de 2022 (1.003), no sobre el capital inicial', () => {
    expect(report.byYear['2022']?.totalReturnPct).toBeCloseTo(3 / 1003, 12);
    expect(report.byYear['2022']?.totalReturnPct).not.toBeCloseTo(3 / 1000, 6);
    expect(report.byYear['2022']?.avgResultPct).toBeCloseTo(0.01, 12);
    expect(report.byYear['2022']?.avgDurationHours).toBeCloseTo(4, 12);
  });

  it('el drawdown de 2022 usa su propia curva: sin caídas en el año, da 0', () => {
    expect(report.byYear['2022']?.maxDrawdownPct).toBe(0);
  });

  it('el drawdown de un año usa el patrimonio al inicio del año como pico', () => {
    const eq = [
      { t: jan1 - DAY, equityUsdt: 1100 },
      { t: jan1 + DAY, equityUsdt: 1050 },
      { t: jan1 + 2 * DAY, equityUsdt: 990 },
    ];
    const r = gridHourlyRunReport(run([grid(-10, jan1 + 2 * DAY)], { equity: eq, finalCapital: 990 }), 1000, config);
    expect(r.byYear['2022']?.maxDrawdownPct).toBeCloseTo(110 / 1100, 12);
    expect(r.byYear['2022']?.totalReturnPct).toBeCloseTo(-10 / 1100, 12);
  });
});

describe('gridHourlyRunReport: descartes', () => {
  const t21 = Date.UTC(2021, 5, 1);
  const t22 = Date.UTC(2022, 5, 1);
  const count = (r: ReturnType<typeof gridHourlyRunReport>, label: string): number | undefined => r.discards.groups.find((g) => g.label === label)?.count;

  it('sin descartes, cada grupo fijo sale con 0 y open_out_of_range y los huecos no aparecen en el total', () => {
    const r = gridHourlyRunReport(run([g1], { finalCapital: 1010 }), 1000, config);
    const labels = r.discards.groups.map((g) => g.label);
    expect(labels).toEqual([
      'Menos de 4 grillas',
      'Apalancamiento mayor a 5x',
      'Apertura fuera del rango',
      'Costos sobre la ganancia',
      'Límite diario',
      'Lugar ocupado',
      'Huecos',
    ]);
    expect(r.discards.groups.every((g) => g.count === 0)).toBe(true);
    expect(r.discards.total).toEqual({});
  });

  it('"menos de 4 grillas" = range_too_narrow + low_profit, y cada grupo suma sus códigos', () => {
    const signals = [
      ev(t21, 'strategy_rejected', 'grid1h:range_too_narrow'),
      ev(t21, 'strategy_rejected', 'grid1h:range_too_narrow'),
      ev(t22, 'strategy_rejected', 'grid1h:low_profit'),
      ev(t22, 'strategy_rejected', 'grid1h:max_leverage'),
      ev(t22, 'risk_rejected', 'risk:cost_to_profit'),
      ev(t22, 'risk_rejected', 'risk:daily_losses'),
      ev(t22, 'risk_rejected', 'risk:daily_losses'),
      ev(t22, 'risk_rejected', 'risk:max_open_bots'),
      ev(t22, 'taken'),
    ];
    const r = gridHourlyRunReport(run([g1], { signals, finalCapital: 1010 }), 1000, config);
    expect(count(r, 'Menos de 4 grillas')).toBe(3);
    expect(count(r, 'Apalancamiento mayor a 5x')).toBe(1);
    expect(count(r, 'Costos sobre la ganancia')).toBe(1);
    expect(count(r, 'Límite diario')).toBe(2);
    expect(count(r, 'Lugar ocupado')).toBe(1);
    expect(r.discards.total['taken']).toBeUndefined();
    expect(r.discards.byYear['2021']).toEqual({ 'grid1h:range_too_narrow': 2 });
    expect(r.discards.byYear['2022']?.['risk:daily_losses']).toBe(2);
  });

  it('open_out_of_range y los huecos aparecen solo si son mayores a 0, y los huecos suman sus cuatro fuentes', () => {
    const dataNotes = {
      entriesDropped: 2,
      openOutOfRange: 3,
      openTradeGaps5m: 1,
      openTradeGaps15m: 4,
      fundingMarkFallbacks: 9,
      fundingMarkFromLastCandle: 9,
      fundingSkippedNoPrice: 9,
    };
    const signals = [ev(t21, 'skipped_gap')];
    const r = gridHourlyRunReport(run([g1], { signals, dataNotes, finalCapital: 1010 }), 1000, config);
    expect(r.discards.total).toEqual({ skipped_gap: 1, open_out_of_range: 3, entries_dropped: 2, open_trade_gaps_5m: 1, open_trade_gaps_15m: 4 });
    expect(count(r, 'Apertura fuera del rango')).toBe(3);
    expect(count(r, 'Huecos')).toBe(8); // 1 + 2 + 1 + 4
    // Las notas de funding no son descartes.
    expect(Object.keys(r.discards.total).some((k) => k.startsWith('funding'))).toBe(false);
  });

  it('con las notas en 0 no se agregan códigos al total', () => {
    const r = gridHourlyRunReport(run([g1], { finalCapital: 1010 }), 1000, config);
    expect(Object.keys(r.discards.total)).toEqual([]);
  });

  it('un código fuera de los grupos sale por su cuenta, en orden alfabético y después de los grupos', () => {
    const signals = [ev(t21, 'strategy_rejected', 'grid1h:zeta'), ev(t21, 'strategy_rejected', 'grid1h:alfa'), ev(t21, 'strategy_rejected', 'grid1h:alfa')];
    const r = gridHourlyRunReport(run([g1], { signals, finalCapital: 1010 }), 1000, config);
    const groups = r.discards.groups;
    expect(groups.slice(-2)).toEqual([
      { label: 'grid1h:alfa', codes: ['grid1h:alfa'], count: 2 },
      { label: 'grid1h:zeta', codes: ['grid1h:zeta'], count: 1 },
    ]);
    expect(groups).toHaveLength(7 + 2);
  });

  it('noSetups va aparte: no entra en los descartes', () => {
    const r = gridHourlyRunReport(run([g1], { noSetups: { adx_too_high: 5, insufficient_candles: 2 }, finalCapital: 1010 }), 1000, config);
    expect(r.noSetups).toEqual({ adx_too_high: 5, insufficient_candles: 2 });
    expect(r.discards.total).toEqual({});
  });
});

describe('buildGridHourlyReport: franja de Asunción', () => {
  /** n de la franja para un grid que abre en `openedAt` (el contexto sale de `buildGridHourlyContext`, con la zona real). */
  function scheduleN(openedAt: number): number {
    const closed = { openedAt, closedAt: openedAt + 10 * HOUR, fundingUsdt: 0, filledOrders: 2, cycles: 1 } as unknown as HourlyGridClosed;
    const plan = {
      hourly: { adx: 15 },
      rangeWindowHours: 24,
      lowerPrice: 100,
      upperPrice: 104,
      rangeWidthPct: 0.04,
      grids: 8,
      levels: [100, 104],
      quantityPerGrid: 1,
      notional: 800,
      leverage: 2,
      decisionClose: 102,
    } as unknown as Parameters<typeof buildGridHourlyContext>[0]['plan'];
    const ctx = buildGridHourlyContext({
      plan,
      closed,
      schedule: { timeZone: 'America/Asuncion', fromHour: 9, toHour: 23 },
      dailyTrend: 'ninguna',
      fundingRateAtDecision: 0,
      atr1h: 1,
    });
    const t = { ...grid(1, openedAt + 10 * HOUR), openedAt, context: ctx };
    return buildGridHourlyReport(reportInput(run([t], { finalCapital: 1001 }))).informative.schedule.n;
  }

  // Julio de 2022: en invierno Paraguay estaba en UTC−4 (el horario de verano UTC−3 era de octubre a marzo). 09:00 local = 13:00 UTC.
  it.each([
    ['2022-07-15T12:59:00Z', 0, '08:59 local (UTC−4): antes de la franja'],
    ['2022-07-15T13:00:00Z', 1, '09:00 local (UTC−4): entra'],
    ['2022-07-16T02:59:00Z', 1, '22:59 local (UTC−4): entra'],
    ['2022-07-16T03:00:00Z', 0, '23:00 local (UTC−4): sale'],
  ])('julio 2022, apertura %s: %i (%s)', (iso, expected) => {
    expect(scheduleN(Date.parse(iso))).toBe(expected);
  });

  // Julio de 2025: Paraguay en UTC−3 todo el año. 09:00 local = 12:00 UTC.
  it.each([
    ['2025-07-15T11:59:00Z', 0, '08:59 local (UTC−3): antes de la franja'],
    ['2025-07-15T12:00:00Z', 1, '09:00 local (UTC−3): entra'],
    ['2025-07-16T01:59:00Z', 1, '22:59 local (UTC−3): entra'],
    ['2025-07-16T02:00:00Z', 0, '23:00 local (UTC−3): sale'],
  ])('julio 2025, apertura %s: %i (%s)', (iso, expected) => {
    expect(scheduleN(Date.parse(iso))).toBe(expected);
  });

  it('la franja cuenta solo los grids dentro y calcula expectativa a mano', () => {
    const trades = [
      grid(2, Date.UTC(2021, 0, 3), { ctx: { inSchedule: true } }),
      grid(-1, Date.UTC(2021, 0, 4), { ctx: { inSchedule: false } }),
      grid(3, Date.UTC(2021, 0, 5), { ctx: { inSchedule: true } }),
    ];
    const { schedule } = buildGridHourlyReport(reportInput(run(trades, { finalCapital: 1004 }))).informative;
    expect(schedule.n).toBe(2);
    expect(schedule.expectancyR).toBeCloseTo(2.5, 12); // (2 + 3) / 2
    expect(schedule.winRate).toBe(1);
    expect(schedule.profitFactor).toBeNull();
  });
});

describe('buildGridHourlyReport: tramo de validación', () => {
  // Período de 10 días desde el 1 de enero: 70% = 7 días, el corte es el 8 de enero a las 00:00 UTC.
  const cut = Date.UTC(2021, 0, 8);
  const period = { from: Date.UTC(2021, 0, 1), to: Date.UTC(2021, 0, 11) };
  const open = (net: number, openedAt: number): GridHourlyTrade => ({ ...grid(net, openedAt + 5 * HOUR), openedAt });

  it('cuenta con openedAt >= corte: el que abre justo en el corte entra y el que abre un ms antes no', () => {
    const trades = [open(2, cut - 1), open(-1, cut), open(3, cut + DAY)];
    const { validationTail } = buildGridHourlyReport(reportInput(run(trades, { finalCapital: 1004 }), period)).informative;
    expect(validationTail.from).toBe(cut);
    expect(validationTail.n).toBe(2);
    expect(validationTail.expectancyR).toBeCloseTo(1, 12); // (−1 + 3) / 2
  });

  it('el criterio es la apertura, no el cierre: abre antes del corte y cierra después, no cuenta', () => {
    const straddle = { ...grid(5, cut + 2 * HOUR), openedAt: cut - HOUR };
    const { validationTail } = buildGridHourlyReport(reportInput(run([straddle], { finalCapital: 1005 }), period)).informative;
    expect(validationTail.n).toBe(0);
    expect(validationTail.expectancyR).toBe(0);
  });

  it('el corte cae a las 00:00 UTC aunque el período empiece a media mañana', () => {
    const p = { from: Date.UTC(2021, 0, 1, 6), to: Date.UTC(2021, 0, 11, 6) }; // from + 7 días = 8 de enero 06:00
    const { validationTail } = buildGridHourlyReport(reportInput(run([open(1, Date.UTC(2021, 0, 8, 1))], { finalCapital: 1001 }), p)).informative;
    expect(validationTail.from).toBe(cut);
    expect(validationTail.n).toBe(1);
  });

  it('un período demasiado corto para partirlo es un error claro, no un informe a medias', () => {
    const tiny = { from: Date.UTC(2021, 0, 1), to: Date.UTC(2021, 0, 1, 12) };
    expect(() => buildGridHourlyReport(reportInput(run([]), tiny))).toThrow(RangeError);
  });
});

describe('veredicto del informe', () => {
  /** 40 grids alternando +a y −b (R = neto, riesgo 1): media (a − b) / 2. Con powerZ en 0 el t es lo que decide. */
  const alternating = (a: number, b: number, n = 40): GridHourlyTrade[] =>
    Array.from({ length: n }, (_, i) => grid(i % 2 === 0 ? a : -b, Date.UTC(2021, 0, 2) + i * HOUR, { durationHours: 1 }));
  const verdictCfg: GridHourlyReportConfig = {
    ...config,
    validation: { ...defaultValidationConfig, powerZ: 0 },
    minTradesForSignificance: 30,
    minTradesForApproval: 40,
  };
  const verdictOf = (trades: GridHourlyTrade[], equityPoints = [{ t: Date.UTC(2021, 0, 3), equityUsdt: 1000 }], cfg = verdictCfg) =>
    buildGridHourlyReport({ ...reportInput(run(trades, { equity: equityPoints, finalCapital: 1000 + trades.reduce((s, t) => s + t.netPnlUsdt, 0) })), config: cfg }).verdict;

  it('aprobada: las cinco condiciones juntas (t 3,06 contra umbral 3)', () => {
    // Valores a mano: media 0,49; desvío muestral = sqrt(40 / 39) = 1,0127; t = 0,49 / (1,0127 / sqrt 40) = 3,06.
    const v = verdictOf(alternating(1.49, 0.51));
    expect(v.result).toBe('aprobada');
    expect(v.failing).toEqual([]);
    expect(v.conditions.find((c) => c.name === 'significance')?.value).toBeCloseTo(3.06, 2);
  });

  it('el borde de t: 2,998 no supera el umbral 3 y queda "no concluyente"; 3,06 sí', () => {
    const below = verdictOf(alternating(1.48, 0.52)); // media 0,48; t = 0,48·sqrt(39) / 1 = 2,998
    expect(below.conditions.find((c) => c.name === 'significance')?.value).toBeCloseTo(2.998, 3);
    expect(below.failing).toEqual(['significance']);
    expect(below.result).toBe('no concluyente');
  });

  it('el t se compara contra minTStatistic de la configuración (con umbral 2,9 el mismo caso pasa)', () => {
    const cfg: GridHourlyReportConfig = { ...verdictCfg, validation: { ...verdictCfg.validation, minTStatistic: 2.9 } };
    expect(verdictOf(alternating(1.48, 0.52), undefined, cfg).result).toBe('aprobada');
  });

  it('no concluyente por pocas operaciones: 39 de 40 falla "trades"', () => {
    const v = verdictOf(alternating(1.49, 0.51, 39));
    expect(v.failing).toContain('trades');
    expect(v.result).toBe('no concluyente');
  });

  it('descartada: expectativa en R negativa, aunque falle más', () => {
    const v = verdictOf(alternating(0.51, 1.49));
    expect(v.result).toBe('descartada');
    expect(v.failing).toContain('expectancy');
  });

  it('no aprobada: todo bien salvo el drawdown (40% con tope 30%)', () => {
    const eq = [
      { t: Date.UTC(2021, 0, 3), equityUsdt: 1000 },
      { t: Date.UTC(2021, 0, 4), equityUsdt: 600 },
      { t: Date.UTC(2021, 0, 5), equityUsdt: 1100 },
    ];
    const v = verdictOf(alternating(1.49, 0.51), eq);
    expect(v.failing).toEqual(['drawdown']);
    expect(v.result).toBe('no aprobada');
  });

  it('el borde del PF: exactamente el mínimo (1,3) falla y apenas arriba pasa', () => {
    // Riesgo 10: ganadoras +13, perdedoras −10; PF = 260 / 200 = 1,3. R = +1,3 y −1.
    const pf = (win: number): GridHourlyTrade[] =>
      Array.from({ length: 40 }, (_, i) => ({ ...grid(i % 2 === 0 ? win : -10, Date.UTC(2021, 0, 2) + i * HOUR), riskUsdt: 10 }));
    const atMin = verdictOf(pf(13));
    expect(atMin.conditions.find((c) => c.name === 'profitFactor')).toMatchObject({ value: 1.3, threshold: 1.3, pass: false });
    expect(atMin.failing).toContain('profitFactor');
    const above = verdictOf(pf(13.01));
    expect(above.conditions.find((c) => c.name === 'profitFactor')?.pass).toBe(true);
  });

  it('sin pérdidas (PF null) con operaciones pasa la condición del PF; sin operaciones no', () => {
    const wins = verdictOf(Array.from({ length: 40 }, (_, i) => grid(1 + (i % 2) * 0.1, Date.UTC(2021, 0, 2) + i * HOUR)));
    expect(wins.conditions.find((c) => c.name === 'profitFactor')).toMatchObject({ value: null, pass: true });
    const none = verdictOf([]);
    expect(none.conditions.find((c) => c.name === 'profitFactor')?.pass).toBe(false);
  });

  it('el veredicto sale de la corrida de costos normales, no de la ×2', () => {
    const input = reportInput(run(alternating(1.49, 0.51), { equity: [{ t: Date.UTC(2021, 0, 3), equityUsdt: 1000 }], finalCapital: 1020 }));
    const r = buildGridHourlyReport({ ...input, config: verdictCfg, costsX2: run(alternating(0.51, 1.49)) });
    expect(r.verdict.result).toBe('aprobada');
    expect(r.costsX2.total.expectancyR).toBeLessThan(0);
  });

  it('siempre trae la frase de la hipótesis', () => {
    expect(verdictOf([]).reminder).toContain('no concluyente');
  });
});

describe('intradayVerdict: bordes con estadísticas dadas', () => {
  const passing: IntradayStats = {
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
  const cfg: GridHourlyReportConfig = { ...config, minTradesForSignificance: 30, minTradesForApproval: 100 };
  const verdictOf = (over: Partial<IntradayStats>) => intradayVerdict({ ...passing, ...over }, cfg);

  it('PF = umbral falla; apenas arriba pasa', () => {
    expect(verdictOf({ profitFactor: 1.3 })).toMatchObject({ result: 'no aprobada', failing: ['profitFactor'] });
    expect(verdictOf({ profitFactor: 1.3000001 }).result).toBe('aprobada');
  });

  it('operaciones: 99 falla y 100 pasa (>=)', () => {
    expect(verdictOf({ n: 99 }).failing).toEqual(['trades']);
    expect(verdictOf({ n: 100 }).result).toBe('aprobada');
  });

  it('drawdown: igual al tope falla; apenas debajo pasa (<)', () => {
    expect(verdictOf({ maxDrawdownPct: 0.3 }).failing).toEqual(['drawdown']);
    expect(verdictOf({ maxDrawdownPct: 0.2999 }).result).toBe('aprobada');
  });

  it('expectativa exactamente 0 no es negativa: no aprobada, no descartada', () => {
    expect(verdictOf({ expectancyR: 0 })).toMatchObject({ result: 'no aprobada', failing: ['expectancy'] });
  });

  it('significancia no concluyente (t = 3 no supera el umbral): no concluyente', () => {
    const v = verdictOf({ significance: { n: 150, mean: 0.3, t: 3, conclusive: false, tradesNeeded: 120 } });
    expect(v.result).toBe('no concluyente');
    expect(v.conditions.find((c) => c.name === 'significance')).toMatchObject({ value: 3, threshold: 3, pass: false });
  });
});

describe('renderGridHourlyReport', () => {
  const input = reportInput(run([g1, g2, g3, g4], { equity, finalCapital: 1006, noSetups: { adx_too_high: 3 } }));
  const text = renderGridHourlyReport(input);

  it('trae las secciones del diseño en orden', () => {
    const titles = ['Qué mide', 'Datos', 'Variantes', 'Resultado total', 'Costos ×2', 'Descartes', 'Informativo', 'Veredicto'];
    const positions = titles.map((t) => text.indexOf(`== ${t}`));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('la tabla de grids muestra los motivos, el total y el promedio a mano', () => {
    const line = text.split('\n').find((l) => l.startsWith('total') && l.includes('0.6%'));
    expect(line).toBeDefined();
    expect(line).toMatch(/total\s+4\s+1\s+1\s+1\s+1\s+0\.6%\s+0\.5%\s+10\.0/); // total 0,6%, promedio 0,475% → 0.5%, 10,0 h
  });

  it('muestra 2021 y 2022, los descartes, "sin setup" y la frase fija del veredicto', () => {
    expect(text).toContain('2021');
    expect(text).toContain('2022');
    expect(text).toContain('Menos de 4 grillas');
    expect(text).toContain('adx_too_high 3');
    expect(text).toContain('grid1h: 1 variante(s)');
    expect(text).toContain('no habilita dinero real');
    expect(text).toContain('Resultado: ');
  });

  it('sin setups muestra "ninguno"', () => {
    expect(renderGridHourlyReport(reportInput(run([g1], { finalCapital: 1010 })))).toContain('Sin setup (informativo): ninguno');
  });

  it('no falla con cero grids', () => {
    expect(() => renderGridHourlyReport(reportInput(run([])))).not.toThrow();
  });
});

describe('no muta las entradas', () => {
  it('buildGridHourlyReport deja el input intacto', () => {
    const input = reportInput(run([g1, g2, g3, g4], { equity, finalCapital: 1006 }));
    const before = JSON.stringify(input);
    buildGridHourlyReport(input);
    expect(JSON.stringify(input)).toBe(before);
  });
});
