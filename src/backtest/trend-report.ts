// Informe de la tendencia de 1h (TB-43, parte 7; diseño en docs/design/TB-43-backtest-tendencia-btc.md, sección 8): resultados en total y por
// año, descartes por motivo, lo informativo (maker, franja de Asunción, tramo de validación, costos ×2), el veredicto de la hipótesis de TB-40
// y el JSON con cada operación y su contexto (listo para la planilla de TB-45). Funciones puras: de las corridas del motor salen el texto de
// la consola y el objeto JSON; escribir archivos y leer la caché lo hace el comando.
import type { IntradayData } from './intraday-data.js';
import type { TrendRunResult, TrendTrade } from './intraday-engine.js';
import {
  HYPOTHESIS_PATH,
  VERDICT_REMINDER,
  WHAT_IT_MEASURES,
  discardLines,
  discardsOf,
  countBy,
  equityDaily,
  fixed,
  intradayVerdict,
  iso,
  sectionWriter,
  shortRow,
  shortStatsOf,
  stageDrawdownLine,
  statsByYear,
  statsOf,
  statsTable,
  table,
  validationCut,
  verdictLines,
  groupDiscards as groupDiscardsBy,
  SHORT_HEADER,
  type DiscardCounts,
  type DiscardGroup,
  type DiscardGroupSpec,
  type DiscardsReport,
  type IntradayReportConfig,
  type IntradayStats,
  type IntradayVerdict,
  type IntradayVerdictResult,
  type ShortStats,
  type VerdictCondition,
} from './intraday-report.js';
import type { Costs } from './types.js';
import type { VariantCount } from './variants.js';

export { shortStatsOf };
export type { DiscardCounts, DiscardGroup, ShortStats, VerdictCondition };

/** Versión del formato del JSON. */
export const TREND_REPORT_SCHEMA_VERSION = 1;

/** Hipótesis de la que sale el veredicto. */
export const TREND_HYPOTHESIS_PATH = HYPOTHESIS_PATH;

/** Frase fija de la hipótesis que acompaña a todo veredicto. */
export const TREND_VERDICT_REMINDER = VERDICT_REMINDER;

/** Aclaración de lo que mide y lo que no, para que el JSON se entienda solo. */
export const TREND_WHAT_IT_MEASURES = WHAT_IT_MEASURES;

/** Reglas de llenado resumidas, para que el JSON se entienda solo. */
export const TREND_FILL_RULES =
  'Decisiones al cierre de 15m con la lectura de la última vela de 1h cerrada; entrada a mercado en la apertura de la primera vela de 5m posterior, ' +
  'con deslizamiento y comisión taker. El objetivo sale al tocarse, como taker con deslizamiento; si caben stop y objetivo en una vela, gana el stop. ' +
  'Capital compuesto, sin escalera ni pausa. El funding se cobra con signo en cada liquidación sobre la posición abierta.';

/** Umbrales del veredicto y del informe (salen de `config`; el comando los arma). `minProfitFactor` es `trend.minProfitFactor`. */
export type TrendReportConfig = IntradayReportConfig;

/** Resumen de un conjunto de operaciones (total o de un año). */
export type TrendStats = IntradayStats;

/** Resultado de una corrida (costos normales o ×2): totales, por año, descartes y notas de datos. */
export interface TrendRunReport {
  total: TrendStats;
  /** Año UTC del cierre → resumen (el último año es parcial). */
  byYear: Record<string, TrendStats>;
  discards: DiscardsReport;
  exitReasons: Record<string, number>;
  dataNotes: TrendRunResult['dataNotes'];
  gapSkips: TrendRunResult['gapSkips'];
  noSetups: Record<string, number>;
  finalCapital: number;
  stageDrawdownWouldPauseAt: number | null;
}

/** Resultado según la hipótesis. */
export type TrendVerdictResult = IntradayVerdictResult;

/** Veredicto: cada condición y el resultado. */
export type TrendVerdict = IntradayVerdict;

// --- Descartes ---

/** Motivos agrupados del informe, en este orden; los códigos que no están en ningún grupo salen cada uno por su cuenta. */
const DISCARD_GROUPS: readonly DiscardGroupSpec[] = [
  { label: 'Apalancamiento mayor a 5x', codes: ['trend:max_leverage'] },
  { label: 'Cantidad por debajo del mínimo', codes: ['trend:min_notional', 'trend:min_qty'] },
  { label: 'Costos sobre la ganancia', codes: ['risk:cost_to_profit'] },
  { label: 'Límite diario', codes: ['risk:daily_losses'] },
  { label: 'Lugar ocupado', codes: ['risk:max_open_bots'] },
  { label: 'Swing del lado equivocado o sin swing', codes: ['trend:swing_wrong_side', 'trend:no_swing'] },
  { label: 'Liquidación cerca', codes: ['trend:liquidation_too_close'] },
  { label: 'Huecos', codes: ['skipped_gap', 'entries_dropped', 'entry_cancelled_gap', 'open_trade_gaps_5m'] },
];

/** Agrupa los códigos en los motivos de la tendencia (o en `groups`, si se pasan). */
export function groupDiscards(counts: DiscardCounts, groups: readonly DiscardGroupSpec[] = DISCARD_GROUPS): DiscardGroup[] {
  return groupDiscardsBy(counts, groups);
}

function trendDiscards(run: TrendRunResult): DiscardsReport {
  const { entriesDropped, entryCancelledGap, openTradeGaps5m } = run.dataNotes;
  return discardsOf(run.signals, { entries_dropped: entriesDropped, entry_cancelled_gap: entryCancelledGap, open_trade_gaps_5m: openTradeGaps5m }, DISCARD_GROUPS);
}

/** Informe de una corrida del motor (costos normales o ×2). */
export function trendRunReport(run: TrendRunResult, initialCapital: number, config: TrendReportConfig): TrendRunReport {
  return {
    total: statsOf(run.trades, run.equity, initialCapital, config),
    byYear: statsByYear(run.trades, run.equity, initialCapital, config),
    discards: trendDiscards(run),
    exitReasons: countBy(run.trades, (t) => t.exitReason),
    dataNotes: run.dataNotes,
    gapSkips: run.gapSkips,
    noSetups: run.noSetups,
    finalCapital: run.finalCapital,
    stageDrawdownWouldPauseAt: run.stageDrawdownWouldPauseAt,
  };
}

// --- Informativo ---

/**
 * La misma operación con ejecución maker, solo informativa: la entrada pasa al cierre de la señal (`signalClose`), sin deslizamiento y con
 * comisión maker; si salió por objetivo, sale a `takeProfitPrice` con comisión maker y sin deslizamiento. El stop, la liquidación y el fin de
 * datos quedan iguales, y el funding y el 1R también. Con `costs` normales (no ×2).
 */
export function makerRepricing(trade: TrendTrade, costs: Costs): TrendTrade {
  const sign = trade.side === 'long' ? 1 : -1;
  const entryFeeTaker = trade.entryPrice * trade.quantity * costs.takerFeeRate;
  const entryFee = trade.signalClose * trade.quantity * costs.makerFeeRate;
  const takeProfit = trade.exitReason === 'take_profit';
  const exitPrice = takeProfit ? trade.takeProfitPrice : trade.exitPrice;
  const exitFee = takeProfit ? exitPrice * trade.quantity * costs.makerFeeRate : trade.feesUsdt - entryFeeTaker;
  const grossPnlUsdt = sign * (exitPrice - trade.signalClose) * trade.quantity;
  const feesUsdt = entryFee + exitFee;
  const netPnlUsdt = grossPnlUsdt - feesUsdt + trade.fundingUsdt;
  return { ...trade, entryPrice: trade.signalClose, exitPrice, grossPnlUsdt, feesUsdt, netPnlUsdt, rMultiple: trade.riskUsdt > 0 ? netPnlUsdt / trade.riskUsdt : 0 };
}

/** Lo informativo, sin veredicto: franja de Asunción, maker y tramo de validación (la expectativa en R y la cantidad de operaciones). */
export interface TrendInformative {
  schedule: ShortStats;
  maker: ShortStats;
  validationTail: { from: number; n: number; expectancyR: number };
}

function informativeOf(base: TrendRunResult, costs: Costs, period: { from: number; to: number }, initialCapital: number, config: TrendReportConfig): TrendInformative {
  const cut = validationCut(period, config);
  const tail = shortStatsOf(base.trades.filter((t) => t.openedAt >= cut), initialCapital);
  return {
    schedule: shortStatsOf(base.trades.filter((t) => t.context.inSchedule), initialCapital),
    maker: shortStatsOf(base.trades.map((t) => makerRepricing(t, costs)), initialCapital),
    validationTail: { from: cut, n: tail.n, expectancyR: tail.expectancyR },
  };
}

// --- Veredicto ---

/** Veredicto según la hipótesis de TB-40 (ver `intradayVerdict`), sobre la corrida de costos normales. */
export function trendVerdict(total: TrendStats, config: TrendReportConfig): TrendVerdict {
  return intradayVerdict(total, config);
}

// --- JSON ---

/** Lo que el informe necesita además de las corridas. */
export interface TrendReportInput {
  /** Corrida de costos normales. */
  base: TrendRunResult;
  /** Corrida de costos ×2. */
  costsX2: TrendRunResult;
  /** Costos normales (los de la corrida base). */
  costs: Costs;
  initialCapital: number;
  /** `[from, to)` en ms UTC, con `to` ya recortado a la última vela de 5m. */
  period: { from: number; to: number };
  config: TrendReportConfig;
  data: IntradayData;
  /** Variante de stop de la corrida (`atr` es la A, `swing` la B). */
  stop: 'atr' | 'swing';
  /** Conteo de variantes del protocolo, incluida esta corrida. */
  variants: VariantCount;
  /** Momento de la corrida (ms UTC); lo pasa el comando. */
  createdAt: number;
  /** El comando tal como se escribió. */
  command: string;
  /** Configuraciones efectivas (trend, hourly, el riesgo efectivo, dailyTrend), tal como se usaron. */
  configs: Record<string, unknown>;
}

/** Informe completo, antes de pasarlo a JSON o a texto. */
export interface TrendReport {
  base: TrendRunReport;
  costsX2: TrendRunReport;
  informative: TrendInformative;
  verdict: TrendVerdict;
}

/** Arma el informe de las dos corridas con lo informativo y el veredicto. */
export function buildTrendReport(input: TrendReportInput): TrendReport {
  const { base, costsX2, costs, initialCapital, period, config } = input;
  const baseReport = trendRunReport(base, initialCapital, config);
  return {
    base: baseReport,
    costsX2: trendRunReport(costsX2, initialCapital, config),
    informative: informativeOf(base, costs, period, initialCapital, config),
    verdict: trendVerdict(baseReport.total, config),
  };
}

/**
 * JSON del informe (`schemaVersion` 1, `kind: 'trend'`). `trades` trae cada operación de la corrida normal con su `context`; las columnas de
 * la planilla de TB-45 salen de sus campos (tabla de la sección 7 del diseño).
 */
export function trendReportJson(input: TrendReportInput, report: TrendReport = buildTrendReport(input)): Record<string, unknown> {
  const { data, period, base } = input;
  const last5m = data.candles5m.at(-1);
  return {
    schemaVersion: TREND_REPORT_SCHEMA_VERSION,
    kind: 'trend',
    createdAt: iso(input.createdAt),
    command: input.command,
    hypothesis: TREND_HYPOTHESIS_PATH,
    whatItMeasures: TREND_WHAT_IT_MEASURES,
    symbol: data.symbol,
    stop: input.stop,
    assumptions: {
      filters: { ...data.filters, fetchedAt: iso(data.filtersFetchedAt) },
      costs: input.costs,
      initialCapital: input.initialCapital,
      configs: input.configs,
      fillRules: TREND_FILL_RULES,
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
    trades: base.trades,
    equityDaily: equityDaily(base.equity),
  };
}

// --- Consola ---

/** Texto de la consola: Qué mide, Datos, Variantes, Resultado total, Por año, Costos ×2, Descartes, Informativo y Veredicto (la ruta del JSON la agrega el comando). */
export function renderTrendReport(input: TrendReportInput, report: TrendReport = buildTrendReport(input)): string {
  const { data, period, variants } = input;
  const { base, costsX2, informative, verdict } = report;
  const { section, text } = sectionWriter();

  section('Qué mide', [TREND_WHAT_IT_MEASURES, `Hipótesis: ${TREND_HYPOTHESIS_PATH}`]);
  section('Datos', [
    `${data.symbol}, stop ${input.stop === 'atr' ? 'A (2 ATR)' : 'B (swing)'}, del ${iso(period.from).slice(0, 10)} al ${iso(period.to).slice(0, 10)}`,
    `Velas: 5m ${data.candles5m.length}, 15m ${data.candles15m.length}, 1h ${data.candles1h.length}, 1d ${data.candles1d.length}; funding ${data.funding.length} filas`,
    `Capital: ${input.initialCapital} USDT, final ${fixed(base.finalCapital)} USDT`,
  ]);
  section('Variantes', [`trend: ${variants.trend ?? 0} variante(s) probada(s) en períodos que se superponen`]);
  section('Resultado total y por año (costos normales; el último año es parcial)', statsTable(base));
  section('Motivos de salida', [Object.entries(base.exitReasons).map(([k, n]) => `${k}: ${n}`).join(', ') || 'sin operaciones']);
  section('Costos ×2', statsTable(costsX2));
  section('Descartes (por año UTC de la decisión)', [
    ...discardLines(base.discards),
    `Sin setup (informativo): ${Object.entries(base.noSetups).map(([k, n]) => `${k} ${n}`).join(', ') || 'ninguno'}`,
  ]);
  section('Informativo (no decide el veredicto)', [
    ...table(SHORT_HEADER, [shortRow('franja 09-23 h Asunción', informative.schedule), shortRow('maker (mismas operaciones)', informative.maker)]),
    `Tramo de validación desde ${iso(informative.validationTail.from).slice(0, 10)}: n ${informative.validationTail.n}, exp. R ${fixed(informative.validationTail.expectancyR, 3)}`,
    stageDrawdownLine(base.stageDrawdownWouldPauseAt),
  ]);
  section('Veredicto', verdictLines(verdict));
  return text();
}
