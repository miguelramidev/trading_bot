// Informe del backtest (TB-16, docs/design/TB-16-backtest.md secciones 7 y 9 y "CLI (contrato)"): arma el JSON (`schemaVersion` 1) y
// las tablas de consola a partir del resultado del estudio o de una corrida suelta. Funciones puras: la hora y la ruta del archivo las
// pone el comando. Fechas en UTC (ISO 8601 en el JSON; AAAA-MM-DD en las tablas); montos en USDT; porcentajes como fracción en el JSON
// y como porcentaje en las tablas.
import type { RegimeConfig } from '../config/regime.js';
import type { ValidationConfig } from '../config/validation.js';
import { assessSignificance, resultsInR, type Metrics, type Significance, type SignalSummary } from '../metrics/index.js';
import type { BacktestData } from './data.js';
import type { Approval, OptimizationRow, RunSummary, SingleRun, StudyConfigs, StudyResult } from './study.js';
import type { Costs } from './types.js';
import type { VariantCount } from './variants.js';

/** Versión del formato del JSON. */
export const REPORT_SCHEMA_VERSION = 1;

/** Aclaración obligatoria del informe: qué mide el backtest y qué no (decisión del CEO). */
export const WHAT_IT_MEASURES =
  'Mide el sistema solo: se toman todas las señales que pasan risk/, sin elegir. ' +
  'No mide las decisiones del CEO: en papel y real el CEO elige qué señales tomar, y ese resultado puede ser mejor o peor que este.';

/** Reglas de llenado resumidas (sección 4 del diseño), para que el JSON se entienda solo. */
export const FILL_RULES =
  'Las decisiones se toman al cierre de la vela y se ejecutan en la apertura de la siguiente, a mercado con deslizamiento y comisión taker. ' +
  'Las órdenes límite del DCA se llenan solo si el precio las atraviesa. Si el stop y el take profit caen en la misma vela, gana el stop; ' +
  'si la apertura salta más allá del stop, se sale en la apertura. En el Grid, una vela hace como máximo un ciclo por intervalo y se toma el peor de los dos recorridos. ' +
  'El funding se cobra en cada liquidación con signo, sobre la posición abierta.';

/** Protocolo de validación (TB-29): el umbral de t y cuántas variantes se probaron en el período (con esta corrida). */
export interface Protocol {
  validation: ValidationConfig;
  /** Operaciones mínimas para hablar de ventaja (`backtest.minTradesForSignificance`). */
  minTrades: number;
  variants: VariantCount;
}

/** Lo que el JSON necesita además de los resultados. */
export interface ReportMeta {
  /** Momento de la corrida (ms UTC); lo pasa el comando. */
  createdAt: number;
  /** Los argumentos del comando tal como se escribieron. */
  command: { strategy: string; symbol: string; from: string; to: string; mode: 'study' | 'single'; capital?: string };
  data: BacktestData;
  configs: StudyConfigs & { regime: RegimeConfig };
  /** Costos base de la corrida (sin multiplicar). */
  costs: Costs;
  protocol: Protocol;
}

/** Objeto JSON del informe. */
export type JsonReport = Record<string, unknown>;

const DAY_MS = 86_400_000;

/** Qué dice el informe de una corrida según su t. */
export const NOT_CONCLUSIVE = 'no concluyente';
const REAL_EDGE = 'ventaja real (t por encima del umbral)';
const significanceOf = (run: RunSummary, protocol: Protocol): Significance =>
  assessSignificance(resultsInR(run.trades), { ...protocol.validation, minTrades: protocol.minTrades });
const conclusionOf = (s: Significance): string => (s.conclusive ? REAL_EDGE : NOT_CONCLUSIVE);

const iso = (ms: number): string => new Date(ms).toISOString();
const isoSeconds = (ms: number): string => iso(ms).replace(/\.\d{3}Z$/, 'Z');
const day = (ms: number): string => iso(ms).slice(0, 10);

// --- JSON ---

/** Un punto por día UTC (el último patrimonio del día), para que el archivo no pese. */
function equityDaily(summary: RunSummary): { t: string; equity: number }[] {
  const lastOfDay = new Map<number, { t: number; equity: number }>();
  for (const point of summary.equity) lastOfDay.set(Math.floor(point.t / DAY_MS), { t: point.t, equity: point.equityUsdt });
  return [...lastOfDay.values()].map((p) => ({ t: iso(p.t), equity: p.equity }));
}

/** `RunReport` del diseño: una corrida completa lista para guardar. */
export function runReportJson(summary: RunSummary): JsonReport {
  return {
    params: summary.params,
    capitalMode: summary.capitalMode,
    period: { from: iso(summary.period.from), to: iso(summary.period.to) },
    endReason: summary.endReason,
    finalCapital: summary.finalCapital,
    metrics: summary.metrics,
    signals: summary.signals,
    noSetups: summary.noSetups,
    planStats: summary.planStats,
    dcaDetail: summary.dcaDetail,
    gridDetail: summary.gridDetail,
    stageDrawdownWouldPauseAt: summary.stageDrawdownWouldPauseAt === null ? null : iso(summary.stageDrawdownWouldPauseAt),
    entriesDropped: summary.dataNotes.entriesDropped,
    ...(summary.ladderStages === null ? {} : { stages: stagesJson(summary) }),
    trades: summary.trades.map((t) => ({ ...t, openedAt: iso(t.openedAt), closedAt: iso(t.closedAt) })),
    equityDaily: equityDaily(summary),
  };
}

function stagesJson(summary: RunSummary): JsonReport[] {
  return (summary.ladderStages ?? []).map((s) => ({
    stage: s.stage,
    start: iso(s.start),
    startCapital: s.startCapital,
    end: s.end === undefined ? null : iso(s.end),
    endCapital: s.endCapital ?? null,
  }));
}

function dataJson(data: BacktestData, fundingMarkFallbacks: Record<string, number>): JsonReport {
  const entries = Object.entries(data).map(([symbol, d]) => [
    symbol,
    {
      historyFrom: d.candles1h[0] === undefined ? null : iso(d.candles1h[0].openTime),
      candles1h: d.candles1h.length,
      candles4h: d.candles4h.length,
      candles1d: d.candles1d.length,
      candleGaps: { '1h': d.candleGaps['1h'].map(gapJson), '4h': d.candleGaps['4h'].map(gapJson), '1d': d.candleGaps['1d'].map(gapJson) },
      fundingRows: d.funding.length,
      fundingGaps: d.fundingGaps.map(gapJson),
      fundingMarkFallbacks: fundingMarkFallbacks[symbol] ?? 0,
    },
  ]);
  return Object.fromEntries(entries) as JsonReport;
}

function gapJson(gap: { from: number; to: number; kind?: string }): JsonReport {
  return { from: iso(gap.from), to: iso(gap.to), ...(gap.kind === undefined ? {} : { kind: gap.kind }) };
}

function assumptionsJson(meta: ReportMeta): JsonReport {
  const filters = Object.entries(meta.data).map(([symbol, d]) => [
    symbol,
    { tickSize: d.filters.tickSize, stepSize: d.filters.stepSize, minQty: d.filters.minQty, minNotional: d.filters.minNotional, fetchedAt: iso(d.filtersFetchedAt) },
  ]);
  const { grid, dca, risk, backtest, regime } = meta.configs;
  return { filters: Object.fromEntries(filters), costs: meta.costs, configs: { grid, dca, risk, regime, backtest }, fillRules: FILL_RULES };
}

function significanceJson(run: RunSummary, protocol: Protocol): JsonReport {
  const s = significanceOf(run, protocol);
  return { n: s.n, meanR: s.mean, t: s.t, minTStatistic: protocol.validation.minTStatistic, conclusion: conclusionOf(s), tradesNeeded: s.tradesNeeded };
}

function baseJson(meta: ReportMeta, fundingMarkFallbacks: Record<string, number>): JsonReport {
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    createdAt: isoSeconds(meta.createdAt),
    command: meta.command,
    whatItMeasures: WHAT_IT_MEASURES,
    assumptions: assumptionsJson(meta),
    data: dataJson(meta.data, fundingMarkFallbacks),
    variants: { overlappingPeriod: meta.protocol.variants, minTStatistic: meta.protocol.validation.minTStatistic, powerZ: meta.protocol.validation.powerZ },
  };
}

function optimizationJson(rows: readonly OptimizationRow[], key: string): JsonReport[] {
  return rows.map((r) => ({ [key]: r.value, metrics: r.metrics, plateauScore: r.plateauScore, eligible: r.eligible }));
}

function pairJson(pair: { base: RunSummary; costsX2: RunSummary } | undefined): JsonReport | undefined {
  return pair === undefined ? undefined : { base: runReportJson(pair.base), costsX2: runReportJson(pair.costsX2) };
}

/** JSON del estudio completo (`schemaVersion` 1, formato del diseño). */
export function studyJson(study: StudyResult, meta: ReportMeta): JsonReport {
  const { validation } = study;
  return {
    ...baseJson(meta, study.ladder.dataNotes.fundingMarkFallbacks),
    split: {
      optimization: { from: iso(study.split.optimization.from), to: iso(study.split.optimization.to) },
      validation: { from: iso(study.split.validation.from), to: iso(study.split.validation.to) },
    },
    optimization: {
      dca: optimizationJson(study.optimization.dca, 'takeProfitPct'),
      grid: optimizationJson(study.optimization.grid, 'rangeCandles'),
      chosen: study.optimization.chosen,
    },
    validation: {
      ...(validation.dca === undefined ? {} : { dca: pairJson(validation.dca) }),
      ...(validation.grid === undefined ? {} : { grid: pairJson(validation.grid) }),
      ...(validation.combined === undefined ? {} : { combined: runReportJson(validation.combined) }),
    },
    significance: {
      ...(validation.dca === undefined ? {} : { dca: significanceJson(validation.dca.base, meta.protocol) }),
      ...(validation.grid === undefined ? {} : { grid: significanceJson(validation.grid.base, meta.protocol) }),
      ...(validation.combined === undefined ? {} : { combined: significanceJson(validation.combined, meta.protocol) }),
    },
    ladder: runReportJson(study.ladder),
    approval: study.approval,
  };
}

/** JSON de una corrida suelta (`--mode single`): el mismo encabezado y un solo `run`. */
export function singleJson(run: SingleRun, meta: ReportMeta): JsonReport {
  const { costsX2, ...base } = run;
  return {
    ...baseJson(meta, base.dataNotes.fundingMarkFallbacks),
    run: runReportJson(base),
    costsX2: { run: runReportJson(costsX2), significance: significanceJson(costsX2, meta.protocol) },
    significance: significanceJson(base, meta.protocol),
  };
}

// --- Tablas de consola ---

function table(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: readonly string[]): string => cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  ').trimEnd();
  return [line(headers), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n');
}

const pct = (fraction: number): string => `${(fraction * 100).toFixed(1)}%`;
const usdt = (value: number): string => value.toFixed(3);
const profitFactor = (value: number | null): string => (value === null ? 'sin pérdidas' : value.toFixed(2));

function metricsCells(m: Metrics): string[] {
  return [
    String(m.n),
    pct(m.winRate),
    usdt(m.avgWinUsdt),
    usdt(m.avgLossUsdt),
    usdt(m.expectancyUsdt),
    pct(m.expectancyPctCapital),
    m.expectancyR.toFixed(3),
    profitFactor(m.profitFactor),
    pct(m.maxDrawdownPct),
    String(m.longestLosingStreak),
    usdt(m.feesUsdt),
    usdt(m.fundingUsdt),
  ];
}

const METRIC_HEADERS = ['n', 'Aciertos', 'Ganancia prom.', 'Pérdida prom.', 'Exp. USDT', 'Exp. %', 'Exp. R', 'PF', 'DD', 'Racha', 'Comisiones', 'Funding'];

const insignificant = (m: Metrics): string => (m.significant ? '' : 'sin significancia');

function optimizationTable(label: string, rows: readonly OptimizationRow[], chosen: number | null, lowSample: boolean, format: (v: number) => string): string {
  if (rows.length === 0) return '';
  const body = rows.map((r) => {
    const notes = [r.value === chosen ? (lowSample ? 'elegido (por defecto, pocas operaciones)' : 'elegido') : '', insignificant(r.metrics)];
    return [format(r.value), String(r.metrics.n), pct(r.metrics.winRate), usdt(r.metrics.expectancyUsdt), usdt(r.plateauScore), notes.filter(Boolean).join('; ')];
  });
  return `${label}\n${table(['Valor', 'n', 'Aciertos', 'Exp. USDT', 'Meseta', 'Nota'], body)}`;
}

function verdict(approval: Approval | undefined): string {
  if (approval === undefined) return '-';
  const failed = [
    approval.expectancyPositive ? '' : 'expectativa <= 0',
    approval.drawdownBelowMax ? '' : 'drawdown alto',
    approval.minTrades ? '' : `pocas operaciones (${approval.trades})`,
  ].filter(Boolean);
  return approval.pass ? 'APROBADA' : `NO (${failed.join(', ')})`;
}

function validationTable(study: StudyResult): string {
  const rows: string[][] = [];
  for (const strategy of ['dca', 'grid'] as const) {
    const pair = study.validation[strategy];
    if (pair === undefined) continue;
    const m = pair.base.metrics.all;
    rows.push([strategy, ...metricsCells(m), usdt(pair.costsX2.metrics.all.expectancyUsdt), verdict(study.approval[strategy]), insignificant(m)]);
  }
  const combined = study.validation.combined;
  if (combined !== undefined) rows.push(['combinada', ...metricsCells(combined.metrics.all), '-', '-', insignificant(combined.metrics.all)]);
  return table(['Estrategia', ...METRIC_HEADERS, 'Exp. USDT x2', 'Veredicto', 'Nota'], rows);
}

/** Operaciones necesarias para mostrar: nunca menos que el mínimo del protocolo. */
const needed = (s: Significance, minTrades: number): string => (s.tradesNeeded === null ? '-' : String(Math.max(s.tradesNeeded, minTrades)));

/** Variantes probadas y t de cada corrida (en R por operación): el protocolo de `docs/backtest.md`. */
function significanceSection(rows: readonly { label: string; run: RunSummary }[], protocol: Protocol): string {
  const { validation, variants } = protocol;
  const body = rows.map(({ label, run }) => {
    const s = significanceOf(run, protocol);
    return [label, String(s.n), s.mean.toFixed(3), s.t === null ? '-' : s.t.toFixed(2), conclusionOf(s), needed(s, protocol.minTrades)];
  });
  const tried = `Variantes probadas en períodos que se superponen (con esta corrida): grid ${variants.grid}, dca ${variants.dca}.`;
  const rule = `Ventaja real solo con t > ${validation.minTStatistic}, al menos ${protocol.minTrades} operaciones y las necesarias según la fórmula; por debajo, ${NOT_CONCLUSIVE}. El papel prueba la ejecución, no la ventaja. ` +
    `Operaciones necesarias: el mayor entre el mínimo y el total para llegar a ese t (z de potencia ${validation.powerZ}).`;
  return `${tried}\n${rule}\n${table(['Estrategia', 'n', 'Media R', 't', 'Conclusión', 'Operaciones necesarias'], body)}`;
}

function signalsLines(label: string, run: RunSummary): string {
  const s: SignalSummary = run.signals;
  const codes = Object.entries(s.rejected).sort((a, b) => b[1] - a[1]);
  const header = `${label}: emitidas ${s.emitted}, tomadas ${s.taken}, huecos saltados ${s.skippedGap}`;
  const body = codes.length === 0 ? '  sin rechazos' : table(['Rechazo', 'Cantidad'], codes.map(([code, n]) => [code, String(n)])).replace(/^/gm, '  ');
  return `${header}\n${body}\n${noSetupsLine(run)}\n${minimumLine(run)}\n  Señales tomadas que no se abrieron (hueco o fin del período): ${run.dataNotes.entriesDropped}`;
}

/** "Sin setup" por la tendencia diaria: no son señales emitidas ni rechazos; el filtro frenó un retroceso ya encontrado. */
function noSetupsLine(run: RunSummary): string {
  const codes = Object.entries(run.noSetups).sort((a, b) => b[1] - a[1]);
  const detail = codes.length === 0 ? 'ninguno' : codes.map(([code, n]) => `${code} ${n}`).join(', ');
  return `  Sin setup por la tendencia diaria (no cuentan como señales; una por vela de 1h con retroceso): ${detail}`;
}

const total = (histogram: Record<number, number>): number => Object.values(histogram).reduce((a, b) => a + b, 0);

/** Con el capital de la corrida, cuántos planes salen con el mínimo de grillas / órdenes DCA. */
function minimumLine(run: RunSummary): string {
  const { planStats } = run;
  const parts = [
    run.params.strategies.includes('grid') ? `Grid con el mínimo de grillas: ${planStats.gridsAtMin} de ${total(planStats.gridsHistogram)}` : '',
    run.params.strategies.includes('dca') ? `DCA con el mínimo de órdenes: ${planStats.dcaAtMin} de ${total(planStats.dcaOrderCountHistogram)}` : '',
  ].filter(Boolean);
  return `  ${parts.join('; ')}`;
}

function pauseLine(run: RunSummary): string {
  const drop = pct(run.stageDrawdownPause);
  return run.stageDrawdownWouldPauseAt === null
    ? `La caída del ${drop} no habría pausado el bot.`
    : `La caída del ${drop} habría pausado el bot el ${day(run.stageDrawdownWouldPauseAt)} (no se pausó).`;
}

const END_REASONS: Record<RunSummary['endReason'], string> = {
  end_of_data: 'terminó el período',
  paused: 'se pausó por la caída de la etapa',
  goal_reached: 'llegó a la meta final',
};

function ladderLines(run: RunSummary): string {
  const stages = (run.ladderStages ?? []).map((s) => {
    const end = s.end === undefined ? 'sigue abierta' : `${day(s.end)}, $${(s.endCapital ?? 0).toFixed(2)}`;
    return `  Etapa ${s.stage}: ${day(s.start)} ($${s.startCapital.toFixed(2)}) -> ${end}`;
  });
  return [...stages, `  Fin: ${END_REASONS[run.endReason]}; capital realizado $${run.finalCapital.toFixed(2)}.`].join('\n');
}

const section = (title: string, body: string): string => `\n== ${title} ==\n${body}`;
const range = (p: { from: number; to: number }): string => `${day(p.from)} a ${day(p.to - 1)}`;

/** Tablas del estudio para la consola: qué mide, optimización, validación, significancia, señales y escalera. */
export function renderStudy(study: StudyResult, protocol: Protocol): string {
  const { chosen } = study.optimization;
  const signals = (['dca', 'grid'] as const).flatMap((s) => {
    const pair = study.validation[s];
    return pair === undefined ? [] : [signalsLines(s, pair.base)];
  });
  const first = study.validation.dca ?? study.validation.grid;
  const significant = [
    ...(['dca', 'grid'] as const).flatMap((s) => {
      const pair = study.validation[s];
      return pair === undefined ? [] : [{ label: s, run: pair.base }];
    }),
    ...(study.validation.combined === undefined ? [] : [{ label: 'combinada', run: study.validation.combined }]),
  ];
  return [
    section('Qué mide y qué no', WHAT_IT_MEASURES),
    section(
      `Optimización (${range(study.split.optimization)}, $${study.ladder.fixedCapital} fijos)`,
      [
        optimizationTable('DCA: take profit', study.optimization.dca, chosen.dca, chosen.lowSample.dca, pct),
        optimizationTable('Grid: rango en velas de 4h', study.optimization.grid, chosen.grid, chosen.lowSample.grid, String),
      ]
        .filter(Boolean)
        .join('\n\n'),
    ),
    section(`Validación (${range(study.split.validation)}, una sola vez con los valores elegidos)`, validationTable(study)),
    first === undefined ? '' : section('Caída de la etapa (corrida fija)', pauseLine(first.base)),
    section('Significancia (validación)', significanceSection(significant, protocol)),
    section(`Señales con $${study.ladder.fixedCapital} (validación)`, signals.join('\n')),
    section(`Escalera (${range(study.ladder.period)}, informativa)`, ladderLines(study.ladder)),
  ]
    .filter(Boolean)
    .join('\n');
}

/** Tablas de una corrida suelta para la consola. */
export function renderSingle(single: SingleRun, protocol: Protocol): string {
  const { costsX2, ...run } = single;
  const label = run.params.strategies.join('+');
  const stress = costsX2.metrics.all;
  return [
    section('Qué mide y qué no', WHAT_IT_MEASURES),
    section(
      `Corrida (${range(run.period)}, ${run.capitalMode === 'ladder' ? 'escalera' : `$${run.fixedCapital} fijos`})`,
      table(['Estrategia', ...METRIC_HEADERS, 'Nota'], [[label, ...metricsCells(run.metrics.all), insignificant(run.metrics.all)]]),
    ),
    section(
      'Con costos de estrés (x2: comisión, deslizamiento)',
      table(['Estrategia', 'n', 'Exp. USDT', 'Exp. R'], [[label, String(stress.n), usdt(stress.expectancyUsdt), stress.expectancyR.toFixed(3)]]),
    ),
    section('Significancia', significanceSection([{ label, run }], protocol)),
    section('Señales', signalsLines(label, run)),
    section(run.capitalMode === 'ladder' ? 'Escalera' : 'Caída de la etapa', run.capitalMode === 'ladder' ? ladderLines(run) : pauseLine(run)),
  ].join('\n');
}
