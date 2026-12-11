// Informe común de los backtests intradía de TB-40 (tendencia de 1h y grid de 1h; diseño en docs/design/TB-44-backtest-grid-1h-btc.md, sección 8):
// estadísticas en total y por año, descartes con grupos como parámetro, el veredicto de las cinco condiciones de la hipótesis, el patrimonio
// diario, el tramo de validación y las tablas de texto. Funciones puras, sin lectura de la caché ni escritura de archivos. Cada estrategia
// (`trend-report.ts`, `grid-hourly-report.ts`) pone lo suyo: grupos de descartes, informativo, JSON y consola.
import type { ValidationConfig } from '../config/validation.js';
import { assessSignificance, computeMetrics, profitFactorR, resultsInR } from '../metrics/index.js';
import type { ClosedTrade, EquityPoint, Metrics, Significance, SignalEvent } from '../metrics/index.js';
import { splitPeriod } from './study.js';

/** Hipótesis de la que sale el veredicto. */
export const HYPOTHESIS_PATH = 'docs/validation/hypotheses/TB-40-tendencia-y-grid-btc.md';

/** Frase fija de la hipótesis que acompaña a todo veredicto. */
export const VERDICT_REMINDER = 'Un resultado "no concluyente" no habilita dinero real.';

/** Aclaración de lo que mide y lo que no, para que el JSON se entienda solo. */
export const WHAT_IT_MEASURES =
  'Mide el sistema solo: se toman todas las señales que pasan risk/, sin elegir. No mide las decisiones del CEO. ' +
  'Un t apenas por encima del umbral es optimista: el período ya fue mirado y la muestra no es independiente.';

/** Umbrales del veredicto y del informe (salen de `config`; el comando los arma). */
export interface IntradayReportConfig {
  validation: ValidationConfig;
  /** `backtest.minTradesForSignificance`. */
  minTradesForSignificance: number;
  /** `backtest.minTradesForApproval`. */
  minTradesForApproval: number;
  /** `backtest.maxDrawdownForApproval` (fracción). */
  maxDrawdownForApproval: number;
  /** Profit factor mínimo (`trend.minProfitFactor` o `gridHourly.minProfitFactor`). */
  minProfitFactor: number;
  /** `backtest.optimizationFraction`: el tramo de validación empieza en `from + fracción` del período, a las 00:00 UTC. */
  optimizationFraction: number;
}

/** Resumen de un conjunto de operaciones (total o de un año). */
export interface IntradayStats {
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

/** Definición de un motivo agrupado (los códigos que suma). */
export interface DiscardGroupSpec {
  label: string;
  codes: readonly string[];
}

/** Descartes de una corrida: totales, por año y agrupados. */
export interface DiscardsReport {
  total: DiscardCounts;
  byYear: Record<string, DiscardCounts>;
  groups: DiscardGroup[];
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
export type IntradayVerdictResult = 'aprobada' | 'no aprobada' | 'no concluyente' | 'descartada';

/** Veredicto: cada condición y el resultado. */
export interface IntradayVerdict {
  result: IntradayVerdictResult;
  conditions: VerdictCondition[];
  /** Nombres de las condiciones que no pasan. */
  failing: VerdictCondition['name'][];
  reminder: string;
}

/** Informe de una corrida que cualquier estrategia intradía comparte: las tablas de texto lo usan. */
export interface IntradayRunBase<S extends IntradayStats = IntradayStats> {
  total: S;
  byYear: Record<string, S>;
  discards: DiscardsReport;
}

const DAY_MS = 86_400_000;

/** Año UTC de un instante (ms). */
export const yearOf = (ms: number): string => String(new Date(ms).getUTCFullYear());

/** ISO 8601 de un instante (ms). */
export const iso = (ms: number): string => new Date(ms).toISOString();

// --- Estadísticas ---

/** PF y expectativa de un grupo cualquiera de operaciones (sin curva de patrimonio). */
export function shortStatsOf(trades: readonly ClosedTrade[], startCapital: number): ShortStats {
  const m = computeMetrics(trades, { startCapital, minTradesForSignificance: 1 });
  return { n: m.n, winRate: m.winRate, expectancyR: m.expectancyR, profitFactor: m.profitFactor, profitFactorR: profitFactorR(trades) };
}

/** Resumen de un conjunto de operaciones con su curva de patrimonio. */
export function statsOf(trades: readonly ClosedTrade[], equity: readonly EquityPoint[], startCapital: number, config: IntradayReportConfig): IntradayStats {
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

/** Patrimonio al inicio de un año UTC: el último punto anterior, o el capital inicial. */
export function yearStartEquity(equity: readonly EquityPoint[], year: string, initialCapital: number): number {
  const yearStart = Date.UTC(Number(year), 0, 1);
  return equity.filter((p) => p.t < yearStart).at(-1)?.equityUsdt ?? initialCapital;
}

/** Años UTC del cierre de las operaciones, en orden. */
export function closeYears(trades: readonly ClosedTrade[]): string[] {
  return [...new Set(trades.map((t) => yearOf(t.closedAt)))].sort();
}

/** Resumen por año UTC del cierre. El drawdown del año usa la curva de ese año y el patrimonio al inicio del año como pico inicial. */
export function statsByYear(trades: readonly ClosedTrade[], equity: readonly EquityPoint[], initialCapital: number, config: IntradayReportConfig): Record<string, IntradayStats> {
  const result: Record<string, IntradayStats> = {};
  for (const year of closeYears(trades)) {
    result[year] = statsOf(
      trades.filter((t) => yearOf(t.closedAt) === year),
      equity.filter((p) => yearOf(p.t) === year),
      yearStartEquity(equity, year, initialCapital),
      config,
    );
  }
  return result;
}

/** Cantidad de elementos por clave. */
export function countBy<T>(items: readonly T[], key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
}

// --- Descartes ---

/** Cuenta los rechazos por código; `skipped_gap` va con su propio código y las señales tomadas no cuentan. */
export function countCodes(signals: readonly SignalEvent[]): DiscardCounts {
  const counts: DiscardCounts = {};
  for (const s of signals) {
    const code = s.outcome === 'skipped_gap' ? 'skipped_gap' : s.outcome === 'taken' ? undefined : s.code;
    if (code !== undefined) counts[code] = (counts[code] ?? 0) + 1;
  }
  return counts;
}

/** Agrupa los códigos en los motivos del informe (los grupos sin casos igual salen, con 0, para que se vea que no pasó); los códigos fuera de todo grupo salen cada uno por su cuenta. */
export function groupDiscards(counts: DiscardCounts, groups: readonly DiscardGroupSpec[]): DiscardGroup[] {
  const grouped = new Set(groups.flatMap((g) => g.codes));
  const rows = groups.map((g) => ({ label: g.label, codes: [...g.codes], count: g.codes.reduce((acc, c) => acc + (counts[c] ?? 0), 0) }));
  const rest = Object.keys(counts).filter((c) => !grouped.has(c)).sort();
  return [...rows, ...rest.map((c) => ({ label: c, codes: [c], count: counts[c] ?? 0 }))];
}

/** Un caso de descarte que no es una señal (un hueco con la posición abierta): instante (ms UTC) y código. */
export interface DiscardEvent {
  t: number;
  code: string;
}

/**
 * Descartes de una corrida: los rechazos de `signals` más los `extraCodes` de las notas de datos (solo los mayores a 0; si una señal ya
 * lleva el mismo código, la nota lo reemplaza, no se suma), en total y por año UTC. El año de una señal es el de la decisión; el de un
 * `extraEvents` es el de su instante. Sin `extraEvents`, los `extraCodes` solo cuentan en el total.
 */
export function discardsOf(
  signals: readonly SignalEvent[],
  extraCodes: DiscardCounts,
  groups: readonly DiscardGroupSpec[],
  extraEvents: readonly DiscardEvent[] = [],
): DiscardsReport {
  const total = countCodes(signals);
  for (const [code, n] of Object.entries(extraCodes)) if (n > 0) total[code] = n;
  const byYear: Record<string, DiscardCounts> = {};
  const years = [...signals.map((s) => yearOf(s.t)), ...extraEvents.map((e) => yearOf(e.t))];
  for (const year of [...new Set(years)].sort()) {
    const counts = countCodes(signals.filter((s) => yearOf(s.t) === year));
    for (const event of extraEvents) if (yearOf(event.t) === year) counts[event.code] = (counts[event.code] ?? 0) + 1;
    byYear[year] = counts;
  }
  return { total, byYear, groups: groupDiscards(total, groups) };
}

// --- Veredicto ---

/**
 * Veredicto según la hipótesis de TB-40, sobre la corrida de costos normales. Orden: expectativa en R negativa es "descartada"; las cinco
 * condiciones juntas son "aprobada"; si falla la significancia o la cantidad de operaciones es "no concluyente"; si no, "no aprobada".
 */
export function intradayVerdict(total: IntradayStats, config: IntradayReportConfig): IntradayVerdict {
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
  let result: IntradayVerdictResult;
  if (total.expectancyR < 0) result = 'descartada';
  else if (failing.length === 0) result = 'aprobada';
  else if (failed('significance') || failed('trades')) result = 'no concluyente';
  else result = 'no aprobada';
  return { result, conditions, failing, reminder: VERDICT_REMINDER };
}

// --- Informativo ---

/** Inicio del tramo de validación (ms UTC): `from + optimizationFraction` del período, a las 00:00 UTC. */
export function validationCut(period: { from: number; to: number }, config: IntradayReportConfig): number {
  return splitPeriod(period, config.optimizationFraction).validation.from;
}

// --- JSON ---

/** Un punto por día UTC (el último patrimonio del día), para que el archivo no pese. */
export function equityDaily(equity: readonly EquityPoint[]): { t: string; equity: number }[] {
  const lastOfDay = new Map<number, EquityPoint>();
  for (const point of equity) lastOfDay.set(Math.floor(point.t / DAY_MS), point);
  return [...lastOfDay.values()].map((p) => ({ t: iso(p.t), equity: p.equityUsdt }));
}

// --- Consola ---

/** Número con decimales fijos; `-` si es `null`. */
export const fixed = (value: number | null, digits = 2): string => (value === null ? '-' : value.toFixed(digits));

/** Fracción como porcentaje con un decimal. */
export const pct = (fraction: number): string => `${(fraction * 100).toFixed(1)}%`;

/** Profit factor; `sin pérdidas` si es `null`. */
export const ratio = (value: number | null): string => (value === null ? 'sin pérdidas' : value.toFixed(2));

/** Tabla de texto: columnas alineadas con espacios. */
export function table(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  const all = [header, ...rows];
  const widths = header.map((_, i) => Math.max(...all.map((r) => (r[i] ?? '').length)));
  return all.map((r) => r.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join('  ').trimEnd());
}

/** Encabezado de la tabla de estadísticas. */
export const STATS_HEADER = ['', 'n', 'aciertos', 'exp. R', 'exp. USDT', 'PF', 'PF en R', 'drawdown', 'racha', 't', 'necesarias'];

/** Fila de la tabla de estadísticas (mismas columnas que `STATS_HEADER`). */
export function statsRow(label: string, s: IntradayStats): string[] {
  return [label, String(s.n), pct(s.winRate), fixed(s.expectancyR, 3), fixed(s.expectancyUsdt), ratio(s.profitFactor), ratio(s.profitFactorR), pct(s.maxDrawdownPct), String(s.longestLosingStreak), fixed(s.significance.t), fixed(s.significance.tradesNeeded, 0)];
}

/** Tabla del total y de cada año. */
export function statsTable(run: Pick<IntradayRunBase, 'total' | 'byYear'>): string[] {
  return table(STATS_HEADER, [statsRow('total', run.total), ...Object.entries(run.byYear).map(([year, s]) => statsRow(year, s))]);
}

/** Fila de lo informativo (franja, maker). */
export function shortRow(label: string, s: ShortStats): string[] {
  return [label, String(s.n), pct(s.winRate), fixed(s.expectancyR, 3), ratio(s.profitFactor), ratio(s.profitFactorR)];
}

/** Encabezado de la tabla de lo informativo. */
export const SHORT_HEADER = ['', 'n', 'aciertos', 'exp. R', 'PF', 'PF en R'];

/** Tabla de descartes: un motivo por fila, con el total y cada año. */
export function discardLines(discards: DiscardsReport): string[] {
  const years = Object.keys(discards.byYear);
  const rows = discards.groups.map((g) => [g.label, String(g.count), ...years.map((y) => String(g.codes.reduce((acc, c) => acc + (discards.byYear[y]?.[c] ?? 0), 0)))]);
  return table(['Motivo', 'total', ...years], rows);
}

const CONDITION_LABELS: Record<VerdictCondition['name'], string> = {
  expectancy: 'Expectativa en R > 0',
  profitFactor: 'Profit factor mayor al mínimo',
  significance: 't mayor al umbral, con operaciones suficientes y necesarias',
  trades: 'Operaciones mínimas para aprobar',
  drawdown: 'Drawdown menor al máximo',
};

/** Líneas del veredicto: cada condición, el resultado y la frase fija. */
export function verdictLines(verdict: IntradayVerdict): string[] {
  return [
    ...verdict.conditions.map((c) => `${c.pass ? 'pasa ' : 'falla'}  ${CONDITION_LABELS[c.name]}: ${fixed(c.value, 3)} (umbral ${c.threshold})`),
    `Resultado: ${verdict.result}`,
    verdict.reminder,
  ];
}

/** Línea de la caída de la etapa (`stageDrawdownWouldPauseAt`). */
export function stageDrawdownLine(wouldPauseAt: number | null): string {
  return wouldPauseAt === null ? 'La caída del 30% de la etapa nunca habría pausado la corrida.' : `La caída del 30% de la etapa habría pausado la corrida el ${iso(wouldPauseAt)}.`;
}

/** Arma un texto de consola con secciones `== Título ==`. */
export function sectionWriter(): { section: (title: string, lines: readonly string[]) => void; text: () => string } {
  const out: string[] = [];
  return {
    section: (title, lines) => void out.push('', `== ${title} ==`, ...lines),
    text: () => out.join('\n').trimStart(),
  };
}
