// Informe de la tendencia de 1h (TB-43, parte 7; diseño en docs/design/TB-43-backtest-tendencia-btc.md, sección 8): resultados en total y por
// año, descartes por motivo, lo informativo (maker, franja de Asunción, tramo de validación, costos ×2), el veredicto de la hipótesis de TB-40
// y el JSON con cada operación y su contexto (listo para la planilla de TB-45). Funciones puras: de las corridas del motor salen el texto de
// la consola y el objeto JSON; escribir archivos y leer la caché lo hace el comando.
import type { ValidationConfig } from '../config/validation.js';
import { assessSignificance, computeMetrics, profitFactorR, resultsInR } from '../metrics/index.js';
import type { ClosedTrade, EquityPoint, Metrics, Significance, SignalEvent } from '../metrics/index.js';
import type { IntradayData } from './intraday-data.js';
import type { TrendRunResult, TrendTrade } from './intraday-engine.js';
import { splitPeriod } from './study.js';
import type { Costs } from './types.js';
import type { VariantCount } from './variants.js';

/** Versión del formato del JSON. */
export const TREND_REPORT_SCHEMA_VERSION = 1;

/** Hipótesis de la que sale el veredicto. */
export const TREND_HYPOTHESIS_PATH = 'docs/validation/hypotheses/TB-40-tendencia-y-grid-btc.md';

/** Frase fija de la hipótesis que acompaña a todo veredicto. */
export const TREND_VERDICT_REMINDER = 'Un resultado "no concluyente" no habilita dinero real.';

/** Aclaración de lo que mide y lo que no, para que el JSON se entienda solo. */
export const TREND_WHAT_IT_MEASURES =
  'Mide el sistema solo: se toman todas las señales que pasan risk/, sin elegir. No mide las decisiones del CEO. ' +
  'Un t apenas por encima del umbral es optimista: el período ya fue mirado y la muestra no es independiente.';

/** Reglas de llenado resumidas, para que el JSON se entienda solo. */
export const TREND_FILL_RULES =
  'Decisiones al cierre de 15m con la lectura de la última vela de 1h cerrada; entrada a mercado en la apertura de la primera vela de 5m posterior, ' +
  'con deslizamiento y comisión taker. El objetivo sale al tocarse, como taker con deslizamiento; si caben stop y objetivo en una vela, gana el stop. ' +
  'Capital compuesto, sin escalera ni pausa. El funding se cobra con signo en cada liquidación sobre la posición abierta.';

/** Umbrales del veredicto y del informe (salen de `config`; el comando los arma). */
export interface TrendReportConfig {
  validation: ValidationConfig;
  /** `backtest.minTradesForSignificance`. */
  minTradesForSignificance: number;
  /** `backtest.minTradesForApproval`. */
  minTradesForApproval: number;
  /** `backtest.maxDrawdownForApproval` (fracción). */
  maxDrawdownForApproval: number;
  /** `trend.minProfitFactor`. */
  minProfitFactor: number;
  /** `backtest.optimizationFraction`: el tramo de validación empieza en `from + fracción` del período, a las 00:00 UTC. */
  optimizationFraction: number;
}

/** Resumen de un conjunto de operaciones (total o de un año). */
export interface TrendStats {
  n: number;
  winRate: number;
  expectancyUsdt: number;
  expectancyR: number;
  /** En USDT; `null` sin pérdidas. */
  profitFactor: number | null;
  /** En R; `null` sin pérdidas. */
  profitFactorR: number | null;
  maxDrawdownPct: number;
  maxDrawdownUsdt: number;
  longestLosingStreak: number;
  netPnlUsdt: number;
  feesUsdt: number;
  fundingUsdt: number;
  significance: Significance;
}

/** Resumen corto de lo informativo (franja y maker). */
export interface ShortStats {
  n: number;
  winRate: number;
  expectancyR: number;
  profitFactor: number | null;
  profitFactorR: number | null;
}

/** Cantidad de rechazos por código (`trend:max_leverage`, `risk:daily_losses`, `skipped_gap`…). */
export type DiscardCounts = Record<string, number>;

/** Un motivo del informe: uno o varios códigos agrupados. */
export interface DiscardGroup {
  label: string;
  codes: string[];
  count: number;
}

/** Resultado de una corrida (costos normales o ×2): totales, por año, descartes y notas de datos. */
export interface TrendRunReport {
  total: TrendStats;
  /** Año UTC del cierre → resumen (el último año es parcial). */
  byYear: Record<string, TrendStats>;
  discards: { total: DiscardCounts; byYear: Record<string, DiscardCounts>; groups: DiscardGroup[] };
  exitReasons: Record<string, number>;
  dataNotes: TrendRunResult['dataNotes'];
  gapSkips: TrendRunResult['gapSkips'];
  noSetups: Record<string, number>;
  finalCapital: number;
  stageDrawdownWouldPauseAt: number | null;
}

/** Una condición del veredicto con su valor y si pasa. */
export interface VerdictCondition {
  name: 'expectancy' | 'profitFactor' | 'significance' | 'trades' | 'drawdown';
  /** Valor medido (`null` si no se puede calcular, por ejemplo el t con menos de 2 operaciones). */
  value: number | null;
  /** Umbral con el que se compara (`>` o `<` según la condición; las operaciones y la significancia, `>=`/`>`). */
  threshold: number;
  pass: boolean;
}

/** Resultado según la hipótesis. */
export type TrendVerdictResult = 'aprobada' | 'no aprobada' | 'no concluyente' | 'descartada';

/** Veredicto: cada condición y el resultado. */
export interface TrendVerdict {
  result: TrendVerdictResult;
  conditions: VerdictCondition[];
  /** Nombres de las condiciones que no pasan. */
  failing: VerdictCondition['name'][];
  reminder: string;
}

const DAY_MS = 86_400_000;

const yearOf = (ms: number): string => String(new Date(ms).getUTCFullYear());
const iso = (ms: number): string => new Date(ms).toISOString();

// --- Estadísticas ---

/** PF y expectativa de un grupo cualquiera de operaciones (sin curva de patrimonio). */
export function shortStatsOf(trades: readonly ClosedTrade[], startCapital: number): ShortStats {
  const m = computeMetrics(trades, { startCapital, minTradesForSignificance: 1 });
  return { n: m.n, winRate: m.winRate, expectancyR: m.expectancyR, profitFactor: m.profitFactor, profitFactorR: profitFactorR(trades) };
}

function statsOf(trades: readonly ClosedTrade[], equity: readonly EquityPoint[], startCapital: number, config: TrendReportConfig): TrendStats {
  const m: Metrics = computeMetrics(trades, { startCapital, minTradesForSignificance: config.minTradesForSignificance, equity });
  return {
    n: m.n,
    winRate: m.winRate,
    expectancyUsdt: m.expectancyUsdt,
    expectancyR: m.expectancyR,
    profitFactor: m.profitFactor,
    profitFactorR: profitFactorR(trades),
    maxDrawdownPct: m.maxDrawdownPct,
    maxDrawdownUsdt: m.maxDrawdownUsdt,
    longestLosingStreak: m.longestLosingStreak,
    netPnlUsdt: m.netPnlUsdt,
    feesUsdt: m.feesUsdt,
    fundingUsdt: m.fundingUsdt,
    significance: assessSignificance(resultsInR(trades), { ...config.validation, minTrades: config.minTradesForSignificance }),
  };
}

/** Resumen por año UTC del cierre. El drawdown del año usa la curva de ese año y el patrimonio al inicio del año como pico inicial. */
function statsByYear(trades: readonly TrendTrade[], equity: readonly EquityPoint[], initialCapital: number, config: TrendReportConfig): Record<string, TrendStats> {
  const years = [...new Set(trades.map((t) => yearOf(t.closedAt)))].sort();
  const result: Record<string, TrendStats> = {};
  for (const year of years) {
    const yearStart = Date.UTC(Number(year), 0, 1);
    const inYear = equity.filter((p) => yearOf(p.t) === year);
    const before = equity.filter((p) => p.t < yearStart).at(-1);
    result[year] = statsOf(
      trades.filter((t) => yearOf(t.closedAt) === year),
      inYear,
      before?.equityUsdt ?? initialCapital,
      config,
    );
  }
  return result;
}

// --- Descartes ---

/** Motivos agrupados del informe, en este orden; los códigos que no están en ningún grupo salen cada uno por su cuenta. */
const DISCARD_GROUPS: readonly { label: string; codes: readonly string[] }[] = [
  { label: 'Apalancamiento mayor a 5x', codes: ['trend:max_leverage'] },
  { label: 'Cantidad por debajo del mínimo', codes: ['trend:min_notional', 'trend:min_qty'] },
  { label: 'Costos sobre la ganancia', codes: ['risk:cost_to_profit'] },
  { label: 'Límite diario', codes: ['risk:daily_losses'] },
  { label: 'Lugar ocupado', codes: ['risk:max_open_bots'] },
  { label: 'Swing del lado equivocado o sin swing', codes: ['trend:swing_wrong_side', 'trend:no_swing'] },
  { label: 'Liquidación cerca', codes: ['trend:liquidation_too_close'] },
  { label: 'Huecos', codes: ['skipped_gap', 'entries_dropped', 'entry_cancelled_gap', 'open_trade_gaps_5m'] },
];

function countCodes(signals: readonly SignalEvent[]): DiscardCounts {
  const counts: DiscardCounts = {};
  for (const s of signals) {
    const code = s.outcome === 'skipped_gap' ? 'skipped_gap' : s.outcome === 'taken' ? undefined : s.code;
    if (code !== undefined) counts[code] = (counts[code] ?? 0) + 1;
  }
  return counts;
}

/** Agrupa los códigos en los motivos del informe (los grupos sin casos igual salen, con 0, para que se vea que no pasó). */
export function groupDiscards(counts: DiscardCounts): DiscardGroup[] {
  const grouped = new Set(DISCARD_GROUPS.flatMap((g) => g.codes));
  const rows = DISCARD_GROUPS.map((g) => ({ label: g.label, codes: [...g.codes], count: g.codes.reduce((acc, c) => acc + (counts[c] ?? 0), 0) }));
  const rest = Object.keys(counts).filter((c) => !grouped.has(c)).sort();
  return [...rows, ...rest.map((c) => ({ label: c, codes: [c], count: counts[c] ?? 0 }))];
}

function discardsOf(run: TrendRunResult): TrendRunReport['discards'] {
  const total = countCodes(run.signals);
  const gaps = { entries_dropped: run.dataNotes.entriesDropped, entry_cancelled_gap: run.dataNotes.entryCancelledGap, open_trade_gaps_5m: run.dataNotes.openTradeGaps5m };
  for (const [code, n] of Object.entries(gaps)) if (n > 0) total[code] = n;
  const byYear: Record<string, DiscardCounts> = {};
  for (const year of [...new Set(run.signals.map((s) => yearOf(s.t)))].sort()) {
    byYear[year] = countCodes(run.signals.filter((s) => yearOf(s.t) === year));
  }
  return { total, byYear, groups: groupDiscards(total) };
}

function countBy<T>(items: readonly T[], key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
}

/** Informe de una corrida del motor (costos normales o ×2). */
export function trendRunReport(run: TrendRunResult, initialCapital: number, config: TrendReportConfig): TrendRunReport {
  return {
    total: statsOf(run.trades, run.equity, initialCapital, config),
    byYear: statsByYear(run.trades, run.equity, initialCapital, config),
    discards: discardsOf(run),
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
  const cut = splitPeriod(period, config.optimizationFraction).validation.from;
  const tail = shortStatsOf(base.trades.filter((t) => t.openedAt >= cut), initialCapital);
  return {
    schedule: shortStatsOf(base.trades.filter((t) => t.context.inSchedule), initialCapital),
    maker: shortStatsOf(base.trades.map((t) => makerRepricing(t, costs)), initialCapital),
    validationTail: { from: cut, n: tail.n, expectancyR: tail.expectancyR },
  };
}

// --- Veredicto ---

/**
 * Veredicto según la hipótesis de TB-40, sobre la corrida de costos normales. Orden: expectativa en R negativa es "descartada"; las cinco
 * condiciones juntas son "aprobada"; si falla la significancia o la cantidad de operaciones es "no concluyente"; si no, "no aprobada".
 */
export function trendVerdict(total: TrendStats, config: TrendReportConfig): TrendVerdict {
  const pf = total.profitFactor;
  const conditions: VerdictCondition[] = [
    { name: 'expectancy', value: total.expectancyR, threshold: 0, pass: total.expectancyR > 0 },
    // Sin pérdidas el PF no tiene tope: pasa, siempre que haya operaciones.
    { name: 'profitFactor', value: pf, threshold: config.minProfitFactor, pass: pf === null ? total.n > 0 : pf > config.minProfitFactor },
    { name: 'significance', value: total.significance.t, threshold: config.validation.minTStatistic, pass: total.significance.conclusive },
    { name: 'trades', value: total.n, threshold: config.minTradesForApproval, pass: total.n >= config.minTradesForApproval },
    { name: 'drawdown', value: total.maxDrawdownPct, threshold: config.maxDrawdownForApproval, pass: total.maxDrawdownPct < config.maxDrawdownForApproval },
  ];
  const failing = conditions.filter((c) => !c.pass).map((c) => c.name);
  const failed = (name: VerdictCondition['name']): boolean => failing.includes(name);
  let result: TrendVerdictResult;
  if (total.expectancyR < 0) result = 'descartada';
  else if (failing.length === 0) result = 'aprobada';
  else if (failed('significance') || failed('trades')) result = 'no concluyente';
  else result = 'no aprobada';
  return { result, conditions, failing, reminder: TREND_VERDICT_REMINDER };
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

/** Un punto por día UTC (el último patrimonio del día), para que el archivo no pese. */
function equityDaily(equity: readonly EquityPoint[]): { t: string; equity: number }[] {
  const lastOfDay = new Map<number, EquityPoint>();
  for (const point of equity) lastOfDay.set(Math.floor(point.t / DAY_MS), point);
  return [...lastOfDay.values()].map((p) => ({ t: iso(p.t), equity: p.equityUsdt }));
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

const fixed = (value: number | null, digits = 2): string => (value === null ? '-' : value.toFixed(digits));
const pct = (fraction: number): string => `${(fraction * 100).toFixed(1)}%`;
const ratio = (value: number | null): string => (value === null ? 'sin pérdidas' : value.toFixed(2));

/** Tabla de texto: columnas alineadas con espacios. */
function table(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  const all = [header, ...rows];
  const widths = header.map((_, i) => Math.max(...all.map((r) => (r[i] ?? '').length)));
  return all.map((r) => r.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join('  ').trimEnd());
}

function statsRow(label: string, s: TrendStats): string[] {
  return [label, String(s.n), pct(s.winRate), fixed(s.expectancyR, 3), fixed(s.expectancyUsdt), ratio(s.profitFactor), ratio(s.profitFactorR), pct(s.maxDrawdownPct), String(s.longestLosingStreak), fixed(s.significance.t), fixed(s.significance.tradesNeeded, 0)];
}

const STATS_HEADER = ['', 'n', 'aciertos', 'exp. R', 'exp. USDT', 'PF', 'PF en R', 'drawdown', 'racha', 't', 'necesarias'];

function statsTable(run: TrendRunReport): string[] {
  return table(STATS_HEADER, [statsRow('total', run.total), ...Object.entries(run.byYear).map(([year, s]) => statsRow(year, s))]);
}

function shortRow(label: string, s: ShortStats): string[] {
  return [label, String(s.n), pct(s.winRate), fixed(s.expectancyR, 3), ratio(s.profitFactor), ratio(s.profitFactorR)];
}

function discardLines(run: TrendRunReport): string[] {
  const years = Object.keys(run.discards.byYear);
  const rows = run.discards.groups.map((g) => [g.label, String(g.count), ...years.map((y) => String(g.codes.reduce((acc, c) => acc + (run.discards.byYear[y]?.[c] ?? 0), 0)))]);
  return table(['Motivo', 'total', ...years], rows);
}

const CONDITION_LABELS: Record<VerdictCondition['name'], string> = {
  expectancy: 'Expectativa en R > 0',
  profitFactor: 'Profit factor mayor al mínimo',
  significance: 't mayor al umbral, con operaciones suficientes y necesarias',
  trades: 'Operaciones mínimas para aprobar',
  drawdown: 'Drawdown menor al máximo',
};

/** Texto de la consola: Qué mide, Datos, Variantes, Resultado total, Por año, Costos ×2, Descartes, Informativo y Veredicto (la ruta del JSON la agrega el comando). */
export function renderTrendReport(input: TrendReportInput, report: TrendReport = buildTrendReport(input)): string {
  const { data, period, variants } = input;
  const { base, costsX2, informative, verdict } = report;
  const out: string[] = [];
  const section = (title: string, lines: readonly string[]): void => void out.push('', `== ${title} ==`, ...lines);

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
    ...discardLines(base),
    `Sin setup (informativo): ${Object.entries(base.noSetups).map(([k, n]) => `${k} ${n}`).join(', ') || 'ninguno'}`,
  ]);
  section('Informativo (no decide el veredicto)', [
    ...table(['', 'n', 'aciertos', 'exp. R', 'PF', 'PF en R'], [shortRow('franja 09-23 h Asunción', informative.schedule), shortRow('maker (mismas operaciones)', informative.maker)]),
    `Tramo de validación desde ${iso(informative.validationTail.from).slice(0, 10)}: n ${informative.validationTail.n}, exp. R ${fixed(informative.validationTail.expectancyR, 3)}`,
    base.stageDrawdownWouldPauseAt === null
      ? 'La caída del 30% de la etapa nunca habría pausado la corrida.'
      : `La caída del 30% de la etapa habría pausado la corrida el ${iso(base.stageDrawdownWouldPauseAt)}.`,
  ]);
  section('Veredicto', [
    ...verdict.conditions.map((c) => `${c.pass ? 'pasa ' : 'falla'}  ${CONDITION_LABELS[c.name]}: ${fixed(c.value, 3)} (umbral ${c.threshold})`),
    `Resultado: ${verdict.result}`,
    verdict.reminder,
  ]);
  return out.join('\n').trimStart();
}
