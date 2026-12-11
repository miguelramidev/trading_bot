// Prueba el JSON del informe del grid de 1h (TB-44, parte 9): versión y tipo, rangeWindowHours, `grids` igual a las operaciones de la corrida
// normal, las columnas de la hoja "Grids" de la planilla (docs/strategies/tendencia-btc/planilla.md) leídas del JSON con valores a mano,
// la curva diaria (un punto por día UTC, el último), las fechas en ISO, el conteo de variantes y que sobrevive a serializarse.
import { describe, expect, it } from 'vitest';
import { defaultValidationConfig } from '../config/validation.js';
import type { GridHourlyContext } from './grid-hourly-context.js';
import { buildGridHourlyReport, gridHourlyReportJson, type GridHourlyReportConfig, type GridHourlyReportInput } from './grid-hourly-report.js';
import type { GridHourlyRunResult, GridHourlyTrade } from './intraday-grid-hourly.js';

const config: GridHourlyReportConfig = {
  validation: defaultValidationConfig,
  minTradesForSignificance: 2,
  minTradesForApproval: 100,
  maxDrawdownForApproval: 0.3,
  minProfitFactor: 1.3,
  optimizationFraction: 0.7,
};
const HOUR = 3_600_000;
const DAY = 86_400_000;

const ctx = (over: Partial<GridHourlyContext>): GridHourlyContext => ({
  asuncion: { date: '2024-01-03', time: '10:30', hour: 10, weekday: 'miércoles' },
  inSchedule: true,
  adx1h: 17.5,
  rangeWindowHours: 48,
  lowerPrice: 40_000,
  upperPrice: 41_200,
  rangeWidthPct: 0.03,
  grids: 12,
  levels: [],
  quantityPerGrid: 0.01,
  notional: 4_000,
  leverage: 3,
  dailyTrend: 'alcista',
  atr1h: 150,
  atr1hPct: 0.00375,
  fundingRateAtDecision: 0.0001,
  fundingUsdt: 0.2,
  fills: 6,
  cycles: 3,
  durationMinutes: 1_500,
  durationHours: 25,
  ...over,
});

const gridA: GridHourlyTrade = {
  id: 'BTCUSDT-grid1h-1',
  strategy: 'grid1h',
  symbol: 'BTCUSDT',
  side: 'neutral',
  openedAt: Date.UTC(2024, 0, 3, 13, 30),
  closedAt: Date.UTC(2024, 0, 4, 14, 30),
  decidedAt: Date.UTC(2024, 0, 3, 13, 0),
  capitalAtOpen: 1_000,
  riskUsdt: 3,
  grossPnlUsdt: 7,
  feesUsdt: 0.5,
  fundingUsdt: 0.2,
  netPnlUsdt: 6.7,
  exitReason: 'take_profit',
  taken: true,
  gridCapitalUsdt: 200,
  exitPrice: 40_600,
  resultPct: 6.7 / 200,
  rMultiple: 6.7 / 3,
  capitalAfterUsdt: 1_006.7,
  context: ctx({}),
};
const gridB: GridHourlyTrade = {
  ...gridA,
  id: 'BTCUSDT-grid1h-2',
  openedAt: Date.UTC(2024, 0, 5, 1, 0),
  closedAt: Date.UTC(2024, 0, 5, 9, 0),
  decidedAt: Date.UTC(2024, 0, 5, 0, 0),
  grossPnlUsdt: -2.9,
  feesUsdt: 0.4,
  fundingUsdt: -0.1,
  netPnlUsdt: -3.4,
  exitReason: 'out_of_range',
  exitPrice: 39_900,
  resultPct: -3.4 / 200,
  rMultiple: -3.4 / 3,
  capitalAfterUsdt: 1_003.3,
  context: ctx({
    asuncion: { date: '2024-01-04', time: '22:00', hour: 22, weekday: 'jueves' },
    inSchedule: true,
    adx1h: 22,
    lowerPrice: 39_800,
    upperPrice: 40_800,
    rangeWidthPct: 1000 / 39_800,
    grids: 10,
    leverage: 2,
    rangeWindowHours: 48,
    durationMinutes: 480,
    durationHours: 8,
  }),
};

const equity = [
  { t: Date.UTC(2024, 0, 3, 14, 0), equityUsdt: 1_000 },
  { t: Date.UTC(2024, 0, 3, 23, 45), equityUsdt: 1_004 },
  { t: Date.UTC(2024, 0, 4, 0, 0), equityUsdt: 1_005 }, // primer punto del 4 de enero
  { t: Date.UTC(2024, 0, 4, 14, 30), equityUsdt: 1_006.7 }, // último del 4 de enero
  { t: Date.UTC(2024, 0, 5, 9, 0), equityUsdt: 1_003.3 },
  { t: Date.UTC(2024, 0, 6, 11, 20), equityUsdt: 1_003.3 },
];

function input(over: Partial<GridHourlyReportInput> = {}): GridHourlyReportInput {
  const base: GridHourlyRunResult = {
    trades: [gridA, gridB],
    signals: [],
    noSetups: {},
    equity,
    finalCapital: 1_003.3,
    stageDrawdownWouldPauseAt: null,
    gapSkips: { '1h': 0, '1h_stale': 0 },
    dataNotes: { entriesDropped: 0, openOutOfRange: 0, openTradeGaps5m: 0, openTradeGaps15m: 0, fundingMarkFallbacks: 0, fundingMarkFromLastCandle: 0, fundingSkippedNoPrice: 0 },
  };
  return {
    base,
    costsX2: { ...base, trades: [], equity: [], finalCapital: 1_000 },
    costs: { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 },
    initialCapital: 1_000,
    period: { from: Date.UTC(2024, 0, 1), to: Date.UTC(2024, 0, 11) },
    config,
    data: {
      symbol: 'BTCUSDT',
      filters: { tickSize: 0.1, stepSize: 0.001, minNotional: 100 },
      filtersFetchedAt: Date.UTC(2024, 0, 2, 8, 0),
      candles5m: [{ openTime: Date.UTC(2024, 0, 6, 11, 15), closeTime: Date.UTC(2024, 0, 6, 11, 20) - 1 }],
      candles15m: [],
      candles1h: [],
      candles1d: [],
      funding: [],
      candleGaps: {},
      fundingGaps: [],
    },
    rangeWindowHours: 48,
    variants: { grid: 0, dca: 0, grid1h: 7 },
    createdAt: Date.UTC(2024, 0, 7, 12),
    command: 'pnpm backtest --strategy grid1h',
    configs: { gridHourly: { rangeCandles: 48 } },
    ...over,
  } as unknown as GridHourlyReportInput;
}

interface Json {
  schemaVersion: number;
  kind: string;
  createdAt: string;
  symbol: string;
  rangeWindowHours: number;
  command: string;
  period: { from: string; to: string; lastCandle5m: string | null; validationCut: string };
  variants: { count: { grid1h?: number; grid: number } };
  assumptions: { filters: { fetchedAt: string }; initialCapital: number };
  base: { total: { n: number; byExit: Record<string, number> } };
  informative: { validationTail: { from: string; n: number } };
  verdict: { result: string };
  grids: GridHourlyTrade[];
  equityDaily: { t: string; equity: number }[];
}

const jsonOf = (i: GridHourlyReportInput): Json => gridHourlyReportJson(i) as unknown as Json;

describe('gridHourlyReportJson', () => {
  const json = jsonOf(input());

  it('trae la versión del formato, el tipo y la variante del rango', () => {
    expect(json.schemaVersion).toBe(1);
    expect(json.kind).toBe('grid1h');
    expect(json.rangeWindowHours).toBe(48);
    expect(json.symbol).toBe('BTCUSDT');
    expect(json.command).toBe('pnpm backtest --strategy grid1h');
  });

  it('rangeWindowHours sigue a la variante pedida (24)', () => {
    expect(jsonOf(input({ rangeWindowHours: 24 })).rangeWindowHours).toBe(24);
  });

  it('las fechas van en ISO UTC', () => {
    expect(json.createdAt).toBe('2024-01-07T12:00:00.000Z');
    expect(json.period.from).toBe('2024-01-01T00:00:00.000Z');
    expect(json.period.to).toBe('2024-01-11T00:00:00.000Z');
    expect(json.period.lastCandle5m).toBe('2024-01-06T11:20:00.000Z');
    expect(json.assumptions.filters.fetchedAt).toBe('2024-01-02T08:00:00.000Z');
    // 70% de 10 días = 7 días desde el 1 de enero: el corte es el 8 a las 00:00 UTC.
    expect(json.period.validationCut).toBe('2024-01-08T00:00:00.000Z');
    expect(json.informative.validationTail.from).toBe('2024-01-08T00:00:00.000Z');
  });

  it('sin velas de 5m, lastCandle5m es null', () => {
    const base = input();
    const empty = jsonOf({ ...base, data: { ...base.data, candles5m: [] } });
    expect(empty.period.lastCandle5m).toBeNull();
  });

  it('variants.count trae grid1h con el conteo de la corrida', () => {
    expect(json.variants.count.grid1h).toBe(7);
    expect(json.variants.count).toEqual({ grid: 0, dca: 0, grid1h: 7 });
  });

  it('grids es igual a las operaciones de la corrida normal, con su contexto (no las de ×2)', () => {
    expect(json.grids).toEqual(input().base.trades);
    expect(json.grids).toHaveLength(2);
    expect(json.grids.map((g) => g.id)).toEqual(['BTCUSDT-grid1h-1', 'BTCUSDT-grid1h-2']);
    expect(json.grids[0]?.context.adx1h).toBe(17.5);
  });

  it('el informe del JSON es el mismo que arma buildGridHourlyReport', () => {
    const report = buildGridHourlyReport(input());
    expect(json.base.total.n).toBe(2);
    expect(json.base.total.byExit).toEqual({ take_profit: 1, stop: 0, out_of_range: 1, end_of_data: 0 });
    expect(json.verdict.result).toBe(report.verdict.result);
  });

  it('acepta un informe ya armado (no lo recalcula)', () => {
    const i = input();
    const report = buildGridHourlyReport(i);
    const custom = { ...report, verdict: { ...report.verdict, result: 'aprobada' as const } };
    expect((gridHourlyReportJson(i, custom) as unknown as Json).verdict.result).toBe('aprobada');
  });

  it('se puede serializar y volver a leer sin perder los grids', () => {
    const back = JSON.parse(JSON.stringify(json)) as Json;
    expect(back.grids).toHaveLength(2);
    expect(back.grids[1]?.exitReason).toBe('out_of_range');
    expect(back.kind).toBe('grid1h');
  });
});

describe('columnas de la hoja "Grids" de la planilla, leídas del JSON', () => {
  // Tabla de la sección 7 del diseño: de cada campo del JSON sale una columna de la hoja.
  const SHEET_EXIT: Record<string, string> = { take_profit: 'TP', stop: 'SL', out_of_range: 'Cierre manual (ruptura)', end_of_data: 'Cierre manual (otro)' };
  const rowOf = (g: GridHourlyTrade) => ({
    apertura: `${g.context.asuncion.date} ${g.context.asuncion.time}`, // B
    cierre: new Date(g.closedAt).toISOString(), // C
    adx: g.context.adx1h, // D
    maximo: g.context.upperPrice, // E
    minimo: g.context.lowerPrice, // F
    ancho: g.context.rangeWidthPct, // G
    niveles: g.context.grids, // H
    apalancamiento: g.context.leverage, // I
    capitalGrid: g.gridCapitalUsdt, // J
    resultadoUsdt: g.netPnlUsdt, // K
    resultadoPct: g.resultPct, // L
    motivo: SHEET_EXIT[g.exitReason], // M
    duracionHoras: g.context.durationHours, // N
  });
  const rows = jsonOf(input()).grids.map(rowOf);

  it('primer grid (cerró por take profit)', () => {
    expect(rows[0]).toEqual({
      apertura: '2024-01-03 10:30',
      cierre: '2024-01-04T14:30:00.000Z',
      adx: 17.5,
      maximo: 41_200,
      minimo: 40_000,
      ancho: 0.03,
      niveles: 12,
      apalancamiento: 3,
      capitalGrid: 200,
      resultadoUsdt: 6.7,
      resultadoPct: 6.7 / 200,
      motivo: 'TP',
      duracionHoras: 25,
    });
  });

  it('segundo grid (salió por rango): motivo "Cierre manual (ruptura)" y duración de 8 h', () => {
    expect(rows[1]).toMatchObject({
      apertura: '2024-01-04 22:00',
      adx: 22,
      maximo: 40_800,
      minimo: 39_800,
      niveles: 10,
      apalancamiento: 2,
      resultadoUsdt: -3.4,
      motivo: 'Cierre manual (ruptura)',
      duracionHoras: 8,
    });
    expect(rows[1]?.ancho).toBeCloseTo(1000 / 39_800, 12); // (E − F) / F, la fórmula de la columna G
    expect(rows[1]?.resultadoPct).toBeCloseTo(-0.017, 12); // K / J = −3,4 / 200
  });

  it('el ancho del rango del JSON coincide con (techo − piso) ÷ piso de la planilla', () => {
    for (const g of jsonOf(input()).grids) {
      expect((g.context.upperPrice - g.context.lowerPrice) / g.context.lowerPrice).toBeCloseTo(g.context.rangeWidthPct, 10);
    }
  });

  it('resultPct = neto ÷ capital del grid en cada grid', () => {
    for (const g of jsonOf(input()).grids) expect(g.resultPct).toBeCloseTo(g.netPnlUsdt / g.gridCapitalUsdt, 12);
  });

  it('los cuatro motivos de salida tienen su texto en la planilla', () => {
    expect(Object.values(SHEET_EXIT)).toHaveLength(4);
    expect(jsonOf(input()).grids.every((g) => SHEET_EXIT[g.exitReason] !== undefined)).toBe(true);
  });

  it('el JSON trae también el bruto (la planilla carga el neto sin comisiones)', () => {
    expect(jsonOf(input()).grids[0]?.grossPnlUsdt).toBe(7);
  });
});

describe('equityDaily', () => {
  it('un punto por día UTC, en orden, con el último patrimonio del día y fechas ISO', () => {
    const daily = jsonOf(input()).equityDaily;
    expect(daily).toEqual([
      { t: '2024-01-03T23:45:00.000Z', equity: 1_004 },
      { t: '2024-01-04T14:30:00.000Z', equity: 1_006.7 },
      { t: '2024-01-05T09:00:00.000Z', equity: 1_003.3 },
      { t: '2024-01-06T11:20:00.000Z', equity: 1_003.3 },
    ]);
  });

  it('el último punto del día 3 no es el primero (1.000), y el del 4 no es el de las 00:00', () => {
    const daily = jsonOf(input()).equityDaily;
    expect(daily.find((p) => p.t.startsWith('2024-01-03'))?.equity).not.toBe(1_000);
    expect(daily.find((p) => p.t.startsWith('2024-01-04'))?.equity).not.toBe(1_005);
  });

  it('un punto exacto a las 00:00 UTC pertenece al día nuevo', () => {
    const i = input();
    const eq = [{ t: Date.UTC(2024, 0, 3, 23, 59), equityUsdt: 1_001 }, { t: Date.UTC(2024, 0, 4), equityUsdt: 1_002 }];
    const daily = jsonOf({ ...i, base: { ...i.base, equity: eq } }).equityDaily;
    expect(daily).toEqual([
      { t: '2024-01-03T23:59:00.000Z', equity: 1_001 },
      { t: '2024-01-04T00:00:00.000Z', equity: 1_002 },
    ]);
  });

  it('sin curva, queda vacío', () => {
    const i = input();
    expect(jsonOf({ ...i, base: { ...i.base, equity: [] } }).equityDaily).toEqual([]);
  });

  it('con 50 días de puntos de 15 minutos, el archivo trae 50 puntos', () => {
    const i = input();
    const start = Date.UTC(2024, 0, 1);
    const eq = Array.from({ length: 50 * 96 }, (_, k) => ({ t: start + k * 15 * 60_000, equityUsdt: 1_000 + k }));
    const daily = jsonOf({ ...i, base: { ...i.base, equity: eq } }).equityDaily;
    expect(daily).toHaveLength(50);
    expect(daily[0]?.equity).toBe(1_000 + 95); // 00:00 a 23:45 del primer día son 96 puntos: el último es el índice 95
    expect(Date.parse(daily[49]!.t) - start).toBe(49 * DAY + 23 * HOUR + 45 * 60_000);
  });
});

describe('no muta las entradas', () => {
  it('gridHourlyReportJson deja el input intacto', () => {
    const i = input();
    const before = JSON.stringify(i);
    gridHourlyReportJson(i);
    expect(JSON.stringify(i)).toBe(before);
  });
});
