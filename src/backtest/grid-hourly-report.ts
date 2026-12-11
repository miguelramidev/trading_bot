// Informe del grid de 1h (TB-44, parte 9; diseño en docs/design/TB-44-backtest-grid-1h-btc.md, sección 8): por corrida (costos normales y ×2),
// en total y por año, la cantidad de grids, cómo cerraron, el resultado total y promedio en %, la duración, el drawdown y el t; los descartes
// por motivo; lo informativo (franja de Asunción, tramo de validación); el veredicto de la hipótesis de TB-40 y el JSON con cada grid y su
// contexto (listo para la hoja "Grids" de la planilla de TB-45). Lo genérico vive en `intraday-report.ts`. Funciones puras: escribir archivos
// y leer la caché lo hace el comando.
import type { ClosedTrade } from '../metrics/index.js';
import type { GridHourlyGapSkips, GridHourlyRunResult, GridHourlyTrade } from './intraday-grid-hourly.js';
import type { IntradayData } from './intraday-data.js';
import {
  HYPOTHESIS_PATH,
  SHORT_HEADER,
  WHAT_IT_MEASURES,
  closeYears,
  countBy,
  discardLines,
  discardsOf,
  equityDaily,
  fixed,
  intradayVerdict,
  iso,
  pct,
  sectionWriter,
  shortRow,
  shortStatsOf,
  stageDrawdownLine,
  statsOf,
  statsRow,
  table,
  validationCut,
  verdictLines,
  yearOf,
  yearStartEquity,
  STATS_HEADER,
  type DiscardGroupSpec,
  type DiscardsReport,
  type IntradayReportConfig,
  type IntradayStats,
  type IntradayVerdict,
  type ShortStats,
} from './intraday-report.js';
import type { Costs } from './types.js';
import type { VariantCount } from './variants.js';

/** Versión del formato del JSON. */
export const GRID_HOURLY_REPORT_SCHEMA_VERSION = 1;

/** Reglas de llenado resumidas, para que el JSON se entienda solo. */
export const GRID_HOURLY_FILL_RULES =
  'Decisión al cierre de cada vela de 1h con el rango de las últimas 24 o 48 velas de 1h; el grid abre en la apertura de la primera vela de 5m posterior ' +
  '(si abre en el piso, el techo o fuera, se cancela). Las órdenes de la grilla se llenan como maker al atravesar un nivel; un ciclo por vela. ' +
  'Sale por stop (PnL del grid ≤ −1,5% del capital del grid, en cualquiera de los dos recorridos de la vela), por take profit (PnL ≥ +3%, en los dos) ' +
  'o a mercado, en la apertura de 5m siguiente, si una vela de 15m cierra fuera del rango. Las salidas a mercado llevan deslizamiento y comisión taker. ' +
  'Capital compuesto, sin escalera ni pausa. El funding se cobra con signo en cada liquidación sobre la posición firmada del grid.';

/** Umbrales del veredicto y del informe (salen de `config`; el comando los arma). `minProfitFactor` es `gridHourly.minProfitFactor`. */
export type GridHourlyReportConfig = IntradayReportConfig;

/** Motivos de cierre de un grid de 1h, en el orden del informe. */
export const GRID_HOURLY_EXIT_REASONS = ['take_profit', 'stop', 'out_of_range', 'end_of_data'] as const;

/** Estadísticas comunes más lo propio del grid: cómo cerraron, resultado en % y duración. */
export interface GridHourlyStats extends IntradayStats {
  /** Cantidad de grids por motivo de cierre (siempre trae los cuatro). */
  byExit: Record<string, number>;
  /** En total, `(capital final − inicial) ÷ inicial`; por año, la suma de los netos del año ÷ el patrimonio al inicio del año. Fracción. */
  totalReturnPct: number;
  /** Promedio de `resultPct` (neto ÷ capital del grid). Fracción; 0 sin grids. */
  avgResultPct: number;
  /** Promedio de `context.durationHours`; 0 sin grids. */
  avgDurationHours: number;
}

/** Resultado de una corrida (costos normales o ×2): totales, por año, descartes y notas de datos. */
export interface GridHourlyRunReport {
  total: GridHourlyStats;
  /** Año UTC del cierre → resumen (el último año es parcial). */
  byYear: Record<string, GridHourlyStats>;
  discards: DiscardsReport;
  noSetups: Record<string, number>;
  dataNotes: GridHourlyRunResult['dataNotes'];
  gapSkips: GridHourlyGapSkips;
  finalCapital: number;
  stageDrawdownWouldPauseAt: number | null;
}

/** Lo informativo, sin veredicto: franja de Asunción y tramo de validación. */
export interface GridHourlyInformative {
  schedule: ShortStats;
  validationTail: { from: number; n: number; expectancyR: number };
}

/** Informe completo, antes de pasarlo a JSON o a texto. */
export interface GridHourlyReport {
  base: GridHourlyRunReport;
  costsX2: GridHourlyRunReport;
  informative: GridHourlyInformative;
  verdict: IntradayVerdict;
}

/** Lo que el informe necesita además de las corridas. */
export interface GridHourlyReportInput {
  /** Corrida de costos normales. */
  base: GridHourlyRunResult;
  /** Corrida de costos ×2. */
  costsX2: GridHourlyRunResult;
  /** Costos normales (los de la corrida base). */
  costs: Costs;
  initialCapital: number;
  /** `[from, to)` en ms UTC, con `to` ya recortado a la última vela de 5m. */
  period: { from: number; to: number };
  config: GridHourlyReportConfig;
  data: IntradayData;
  /** Variante: velas de 1h del rango (24 o 48). */
  rangeWindowHours: 24 | 48;
  /** Conteo de variantes del protocolo, incluida esta corrida. */
  variants: VariantCount & { grid1h?: number };
  /** Momento de la corrida (ms UTC); lo pasa el comando. */
  createdAt: number;
  /** El comando tal como se escribió. */
  command: string;
  /** Configuraciones efectivas (gridHourly, hourly, el riesgo efectivo, dailyTrend), tal como se usaron. */
  configs: Record<string, unknown>;
}

// --- Estadísticas ---

const mean = (values: readonly number[]): number => (values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length);

/** Lo propio del grid sobre las estadísticas comunes. */
function withGridExtras(stats: IntradayStats, grids: readonly GridHourlyTrade[], totalReturnPct: number): GridHourlyStats {
  return {
    ...stats,
    byExit: { ...Object.fromEntries(GRID_HOURLY_EXIT_REASONS.map((r) => [r, 0])), ...countBy(grids, (g) => g.exitReason) },
    totalReturnPct,
    avgResultPct: mean(grids.map((g) => g.resultPct)),
    avgDurationHours: mean(grids.map((g) => g.context.durationHours)),
  };
}

function gridStatsByYear(run: GridHourlyRunResult, initialCapital: number, config: GridHourlyReportConfig): Record<string, GridHourlyStats> {
  const result: Record<string, GridHourlyStats> = {};
  for (const year of closeYears(run.trades)) {
    const grids = run.trades.filter((g) => yearOf(g.closedAt) === year);
    const start = yearStartEquity(run.equity, year, initialCapital);
    const stats = statsOf(grids, run.equity.filter((p) => yearOf(p.t) === year), start, config);
    result[year] = withGridExtras(stats, grids, grids.reduce((acc, g) => acc + g.netPnlUsdt, 0) / start);
  }
  return result;
}

// --- Descartes ---

/** Motivos agrupados del informe, en este orden; los códigos que no están en ningún grupo salen cada uno por su cuenta. */
const DISCARD_GROUPS: readonly DiscardGroupSpec[] = [
  { label: 'Menos de 4 grillas', codes: ['grid1h:range_too_narrow', 'grid1h:low_profit'] },
  { label: 'Apalancamiento mayor a 5x', codes: ['grid1h:max_leverage'] },
  { label: 'Apertura fuera del rango', codes: ['open_out_of_range'] },
  { label: 'Costos sobre la ganancia', codes: ['risk:cost_to_profit'] },
  { label: 'Límite diario', codes: ['risk:daily_losses'] },
  { label: 'Lugar ocupado', codes: ['risk:max_open_bots'] },
  { label: 'Huecos', codes: ['skipped_gap', 'entries_dropped', 'open_trade_gaps_5m', 'open_trade_gaps_15m'] },
];

function gridDiscards(run: GridHourlyRunResult): DiscardsReport {
  const { openOutOfRange, entriesDropped, openTradeGaps5m, openTradeGaps15m } = run.dataNotes;
  return discardsOf(
    run.signals,
    { open_out_of_range: openOutOfRange, entries_dropped: entriesDropped, open_trade_gaps_5m: openTradeGaps5m, open_trade_gaps_15m: openTradeGaps15m },
    DISCARD_GROUPS,
    [...(run.openTradeGapEvents ?? []), ...(run.entryDiscardEvents ?? [])],
  );
}

/** Informe de una corrida del grid de 1h (costos normales o ×2). */
export function gridHourlyRunReport(run: GridHourlyRunResult, initialCapital: number, config: GridHourlyReportConfig): GridHourlyRunReport {
  const total = statsOf(run.trades, run.equity, initialCapital, config);
  return {
    total: withGridExtras(total, run.trades, (run.finalCapital - initialCapital) / initialCapital),
    byYear: gridStatsByYear(run, initialCapital, config),
    discards: gridDiscards(run),
    noSetups: run.noSetups,
    dataNotes: run.dataNotes,
    gapSkips: run.gapSkips,
    finalCapital: run.finalCapital,
    stageDrawdownWouldPauseAt: run.stageDrawdownWouldPauseAt,
  };
}

// --- Informativo y veredicto ---

function informativeOf(base: GridHourlyRunResult, period: { from: number; to: number }, initialCapital: number, config: GridHourlyReportConfig): GridHourlyInformative {
  const cut = validationCut(period, config);
  const tail = shortStatsOf(base.trades.filter((g: ClosedTrade) => g.openedAt >= cut), initialCapital);
  return {
    schedule: shortStatsOf(base.trades.filter((g) => g.context.inSchedule), initialCapital),
    validationTail: { from: cut, n: tail.n, expectancyR: tail.expectancyR },
  };
}

/** Arma el informe de las dos corridas con lo informativo y el veredicto (sobre la corrida de costos normales). */
export function buildGridHourlyReport(input: GridHourlyReportInput): GridHourlyReport {
  const { base, costsX2, initialCapital, period, config } = input;
  const baseReport = gridHourlyRunReport(base, initialCapital, config);
  return {
    base: baseReport,
    costsX2: gridHourlyRunReport(costsX2, initialCapital, config),
    informative: informativeOf(base, period, initialCapital, config),
    verdict: intradayVerdict(baseReport.total, config),
  };
}

// --- JSON ---

/**
 * JSON del informe (`schemaVersion` 1, `kind: 'grid1h'`). `grids` trae cada grid de la corrida normal con su `context`; las columnas de la
 * hoja "Grids" de la planilla de TB-45 salen de sus campos (tabla de la sección 7 del diseño). `equityDaily` es la curva de patrimonio diaria.
 */
export function gridHourlyReportJson(input: GridHourlyReportInput, report: GridHourlyReport = buildGridHourlyReport(input)): Record<string, unknown> {
  const { data, period, base } = input;
  const last5m = data.candles5m.at(-1);
  return {
    schemaVersion: GRID_HOURLY_REPORT_SCHEMA_VERSION,
    kind: 'grid1h',
    createdAt: iso(input.createdAt),
    command: input.command,
    hypothesis: HYPOTHESIS_PATH,
    whatItMeasures: WHAT_IT_MEASURES,
    symbol: data.symbol,
    rangeWindowHours: input.rangeWindowHours,
    assumptions: {
      filters: { ...data.filters, fetchedAt: iso(data.filtersFetchedAt) },
      costs: input.costs,
      initialCapital: input.initialCapital,
      configs: input.configs,
      fillRules: GRID_HOURLY_FILL_RULES,
    },
    data: {
      candles: { '5m': data.candles5m.length, '15m': data.candles15m.length, '1h': data.candles1h.length, '1d': data.candles1d.length },
      candleGaps: data.candleGaps,
      fundingRows: data.funding.length,
      fundingGaps: data.fundingGaps,
    },
    period: { from: iso(period.from), to: iso(period.to), lastCandle5m: last5m ? iso(last5m.closeTime + 1) : null, validationCut: iso(report.informative.validationTail.from) },
    variants: { count: input.variants, rule: 'Cada variante probada se cuenta; hay ventaja real solo con t mayor a minTStatistic (protocolo de docs/backtest.md, sección 7).' },
    base: report.base,
    costsX2: report.costsX2,
    informative: { ...report.informative, validationTail: { ...report.informative.validationTail, from: iso(report.informative.validationTail.from) } },
    verdict: report.verdict,
    grids: base.trades,
    equityDaily: equityDaily(base.equity),
  };
}

// --- Consola ---

const GRID_HEADER = ['', 'grids', 'TP', 'SL', 'fuera de rango', 'fin de datos', 'total %', 'promedio %', 'duración h', 'drawdown', 't'];

function gridRow(label: string, s: GridHourlyStats): string[] {
  const exit = (reason: string): string => String(s.byExit[reason] ?? 0);
  return [label, String(s.n), exit('take_profit'), exit('stop'), exit('out_of_range'), exit('end_of_data'), pct(s.totalReturnPct), pct(s.avgResultPct), fixed(s.avgDurationHours, 1), pct(s.maxDrawdownPct), fixed(s.significance.t)];
}

/** Dos tablas del total y de cada año: cómo cerraron los grids y las estadísticas comunes. */
function runTables(run: Pick<GridHourlyRunReport, 'total' | 'byYear'>): string[] {
  const rows: [string, GridHourlyStats][] = [['total', run.total], ...Object.entries(run.byYear)];
  return [...table(GRID_HEADER, rows.map(([label, s]) => gridRow(label, s))), '', ...table(STATS_HEADER, rows.map(([label, s]) => statsRow(label, s)))];
}

/** Texto de la consola: Qué mide, Datos, Variantes, Resultado total y por año, Costos ×2, Descartes, Informativo y Veredicto (la ruta del JSON la agrega el comando). */
export function renderGridHourlyReport(input: GridHourlyReportInput, report: GridHourlyReport = buildGridHourlyReport(input)): string {
  const { data, period, variants } = input;
  const { base, costsX2, informative, verdict } = report;
  const { section, text } = sectionWriter();

  section('Qué mide', [WHAT_IT_MEASURES, `Hipótesis: ${HYPOTHESIS_PATH}`]);
  section('Datos', [
    `${data.symbol}, grid de 1h con rango de ${input.rangeWindowHours} velas, del ${iso(period.from).slice(0, 10)} al ${iso(period.to).slice(0, 10)}`,
    `Velas: 5m ${data.candles5m.length}, 15m ${data.candles15m.length}, 1h ${data.candles1h.length}, 1d ${data.candles1d.length}; funding ${data.funding.length} filas`,
    `Capital: ${input.initialCapital} USDT, final ${fixed(base.finalCapital)} USDT`,
  ]);
  section('Variantes', [`grid1h: ${variants.grid1h ?? 0} variante(s) probada(s) en períodos que se superponen`]);
  section('Resultado total y por año (costos normales; el último año es parcial)', runTables(base));
  section('Costos ×2', runTables(costsX2));
  section('Descartes (por año UTC de la decisión)', [
    ...discardLines(base.discards),
    `Sin setup (informativo): ${Object.entries(base.noSetups).map(([k, n]) => `${k} ${n}`).join(', ') || 'ninguno'}`,
  ]);
  section('Informativo (no decide el veredicto)', [
    ...table(SHORT_HEADER, [shortRow('franja 09-23 h Asunción', informative.schedule)]),
    `Tramo de validación desde ${iso(informative.validationTail.from).slice(0, 10)}: n ${informative.validationTail.n}, exp. R ${fixed(informative.validationTail.expectancyR, 3)}`,
    stageDrawdownLine(base.stageDrawdownWouldPauseAt),
  ]);
  section('Veredicto', verdictLines(verdict));
  return text();
}
