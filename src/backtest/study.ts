// Estudio del backtest (TB-16, docs/design/TB-16-backtest.md sección 7). Función pura: recibe los datos ya cargados y la configuración,
// y llama al motor. Parte el período en optimización (70% más viejo, corte a las 00:00 UTC) y validación (30% más nuevo), elige el
// take profit del DCA y el rango del Grid por meseta, valida una sola vez (con costos normales y ×2) y corre la escalera sobre todo el
// período. Sin reloj, red ni base. Montos en USDT; porcentajes como fracción; tiempos en ms UTC.
import type { BacktestConfig } from '../config/backtest.js';
import type { BreakoutConfig } from '../config/breakout.js';
import type { DcaConfig } from '../config/dca.js';
import type { GridConfig } from '../config/grid.js';
import type { RiskConfig } from '../config/risk.js';
import {
  computeMetrics,
  countSignals,
  groupMetrics,
  type EquityPoint,
  type Metrics,
  type MetricsOptions,
  type MetricsStrategy,
  type SignalSummary,
} from '../metrics/index.js';
import type { StageRecord } from './account.js';
import { scaleCosts } from './costs.js';
import type { BacktestData } from './data.js';
import { runBacktest, type BacktestTrade, type BreakoutOrderCounts, type PlanStats, type RunEndReason, type RunResult, type RunSpec } from './engine.js';
import type { Costs } from './types.js';

const DAY_MS = 86_400_000;

/** Una pérdida cuenta como "más que lo planeado" si supera 1R por más que este margen (USDT), para no contar ruido de redondeo. */
const LOSS_OVER_PLANNED_EPSILON = 1e-9;

/** Estrategia que se puede correr. */
export type StudyStrategy = 'grid' | 'dca' | 'breakout';

/** Período `[from, to)` en ms UTC (`to` no incluido). */
export interface Period {
  from: number;
  to: number;
}

/** Qué estudiar: estrategias, pares y período `[from, to)`. */
export interface StudyRequest {
  strategies: readonly StudyStrategy[];
  symbols: readonly string[];
  from: number;
  to: number;
}

/** Configuración de la corrida. `grid`, `dca`, `breakout` y `risk` traen los valores por defecto; el estudio cambia solo el TP y el rango. */
export interface StudyConfigs {
  grid: GridConfig;
  dca: DcaConfig;
  breakout: BreakoutConfig;
  risk: RiskConfig;
  backtest: BacktestConfig;
}

/** Operaciones por motivo de salida y cuántas perdieron más que el 1R del plan (valida el modelo de riesgo). */
interface StrategyDetail {
  byExitReason: Record<string, number>;
  lossOverPlanned: number;
}

/** Detalle del DCA: histograma de órdenes llenas y cuántas tocaron el stop con todas las órdenes llenas (el peor caso). */
export interface DcaDetail extends StrategyDetail {
  filledOrdersHistogram: Record<number, number>;
  stoppedAllFilled: number;
}

/** Detalle del Grid: ciclos totales. */
export interface GridDetail extends StrategyDetail {
  cyclesTotal: number;
}

/** Detalle del breakout: salidas, pérdidas mayores que 1R y qué pasó con cada orden límite puesta. */
export interface BreakoutDetail extends StrategyDetail {
  orders: BreakoutOrderCounts;
}

/** Resultado resumido de una corrida: métricas, señales, planes y las operaciones. */
export interface RunSummary {
  params: { strategies: readonly MetricsStrategy[]; symbols: readonly string[]; dcaTakeProfitPct: number; gridRangeCandles: number };
  capitalMode: RunSpec['capitalMode'];
  period: Period;
  metrics: {
    all: Metrics;
    byStrategy: Record<string, Metrics>;
    bySymbol: Record<string, Metrics>;
    byStrategySymbol: Record<string, Metrics>;
  };
  signals: SignalSummary;
  /** Evaluaciones frenadas por la tendencia diaria, por código; no son señales (ver `RunResult.noSetups`). */
  noSetups: Record<string, number>;
  planStats: PlanStats;
  dcaDetail: DcaDetail;
  gridDetail: GridDetail;
  /** Solo si la corrida incluye el breakout. */
  breakoutDetail?: BreakoutDetail;
  endReason: RunEndReason;
  finalCapital: number;
  /** Solo en la escalera. */
  ladderStages: StageRecord[] | null;
  stageDrawdownWouldPauseAt: number | null;
  /** Capital de la corrida fija (`backtest.fixedCapital`) y caída de la etapa que pausa (`risk.stageDrawdownPause`), para el informe. */
  fixedCapital: number;
  stageDrawdownPause: number;
  dataNotes: RunResult['dataNotes'];
  trades: BacktestTrade[];
  /** Patrimonio al cierre de cada vela de 1h (los depósitos de la escalera ya descontados). */
  equity: EquityPoint[];
}

/** Un valor candidato de la optimización con sus métricas y su puntaje de meseta. */
export interface OptimizationRow {
  value: number;
  metrics: Metrics;
  /** Promedio de la expectativa por operación (USDT) del valor y de sus vecinos en la lista. */
  plateauScore: number;
  /** `n >= minTradesForSignificance`: solo estos pueden ser elegidos. */
  eligible: boolean;
}

/** Resultado de elegir un valor por meseta. */
export interface PlateauChoice {
  /** Puntaje de meseta de cada fila, en el orden de entrada. */
  scores: number[];
  chosen: number;
  /** Ningún valor llegó al mínimo de operaciones: no se elige por meseta y queda el valor por defecto de la config. */
  lowSample: boolean;
}

/** La "optimización" del breakout: no hay candidatos, es una sola corrida en el tramo de optimización con la temporalidad de la config. */
export interface BreakoutOptimization {
  timeframe: BreakoutConfig['timeframe'];
  run: RunSummary;
  /** La misma corrida con los costos de estrés (x2), para la expectativa de todo el período con x2. */
  costsX2: RunSummary;
}

/** Métricas del breakout en una corrida continua sobre todo el período. */
export interface FullPeriodMetrics {
  n: number;
  winRate: number;
  expectancyUsdt: number;
  expectancyR: number;
  /** Del patrimonio valuado al mercado al cierre de cada vela de 1h en la corrida continua: la misma definición que `--mode single` (el DCA de referencia). */
  maxDrawdownPct: number;
}

/** El breakout sobre todo el período: lo que la hipótesis de TB-34 compara con el DCA. */
export interface BreakoutFullPeriod {
  base: FullPeriodMetrics;
  costsX2: FullPeriodMetrics;
  /** Órdenes límite de la corrida continua (costos normales). */
  orders: BreakoutOrderCounts;
  /** Operaciones de la corrida continua (costos normales): de ahí sale el t de todo el período. */
  trades: BacktestTrade[];
}

/** Condiciones de aprobación de una estrategia, cada una por separado. */
export interface Approval {
  expectancyPositive: boolean;
  drawdownBelowMax: boolean;
  minTrades: boolean;
  /** Operaciones de la optimización (con el valor elegido) más las de la validación. */
  trades: number;
  pass: boolean;
}

/** Resultado del estudio completo. */
export interface StudyResult {
  split: { optimization: Period; validation: Period };
  optimization: {
    dca: OptimizationRow[];
    grid: OptimizationRow[];
    chosen: { dca: number | null; grid: number | null; lowSample: { dca: boolean; grid: boolean } };
    /** Solo si el estudio incluye el breakout. */
    breakout?: BreakoutOptimization;
  };
  validation: {
    dca?: { base: RunSummary; costsX2: RunSummary };
    grid?: { base: RunSummary; costsX2: RunSummary };
    breakout?: { base: RunSummary; costsX2: RunSummary };
    /** Solo con más de una estrategia: comparten la cuenta, como en la realidad. */
    combined?: RunSummary;
  };
  ladder: RunSummary;
  approval: { dca?: Approval; grid?: Approval; breakout?: Approval };
  /** Solo con breakout. */
  breakoutFullPeriod?: BreakoutFullPeriod;
}

/** Costos de ejecución de los simuladores: comisión maker del Grid, taker y deslizamiento de `risk`. */
export function costsOf(configs: Pick<StudyConfigs, 'grid' | 'risk'>): Costs {
  return { makerFeeRate: configs.grid.makerFeeRate, takerFeeRate: configs.risk.takerFeeRate, slippageRate: configs.risk.slippageRate };
}

/**
 * Corte entre optimización y validación: `from + fraction × (to − from)`, redondeado hacia abajo a las 00:00 UTC.
 * @throws RangeError si el corte no deja al menos un día en cada tramo.
 */
export function splitPeriod(period: Period, fraction: number): { optimization: Period; validation: Period } {
  const split = Math.floor((period.from + fraction * (period.to - period.from)) / DAY_MS) * DAY_MS;
  if (split - period.from < DAY_MS || period.to - split < DAY_MS) {
    throw new RangeError('El período es demasiado corto para partirlo en optimización y validación: usá un rango más largo.');
  }
  return { optimization: { from: period.from, to: split }, validation: { from: split, to: period.to } };
}

function isFlat(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-12;
}

/**
 * Elige un valor por meseta. El puntaje de cada fila es el promedio de la expectativa (USDT) de la fila y de sus vecinos inmediatos
 * en la lista (la lista se toma en el orden dado). Se elige el mayor puntaje entre las filas con `n >= minTrades`; si empatan, gana
 * `defaultValue` (o, si no está entre las empatadas, la primera). Si ninguna llega al mínimo (`lowSample`), queda `defaultValue`.
 */
export function choosePlateau(
  rows: readonly { value: number; n: number; expectancyUsdt: number }[],
  defaultValue: number,
  minTrades: number,
): PlateauChoice {
  const scores = rows.map((_, i) => {
    const group = rows.slice(Math.max(0, i - 1), i + 2);
    return group.reduce((acc, r) => acc + r.expectancyUsdt, 0) / group.length;
  });
  const eligible = rows.map((row, i) => ({ value: row.value, score: scores[i] ?? 0, n: row.n })).filter((r) => r.n >= minTrades);
  const best = Math.max(...eligible.map((r) => r.score));
  const tied = eligible.filter((r) => isFlat(r.score, best));
  if (tied.length === 0) return { scores, chosen: defaultValue, lowSample: true };
  const chosen = tied.find((r) => r.value === defaultValue) ?? tied[0];
  return { scores, chosen: chosen?.value ?? defaultValue, lowSample: false };
}

function countBy<T>(items: readonly T[], key: (item: T) => string | number): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
}

const lostMoreThanPlanned = (t: BacktestTrade): boolean => t.netPnlUsdt < -t.riskUsdt - LOSS_OVER_PLANNED_EPSILON;

function dcaDetailOf(trades: readonly BacktestTrade[]): DcaDetail {
  const dca = trades.filter((t) => t.strategy === 'dca');
  return {
    byExitReason: countBy(dca, (t) => t.exitReason),
    filledOrdersHistogram: countBy(dca, (t) => t.filledOrders),
    stoppedAllFilled: dca.filter((t) => (t.exitReason === 'stop' || t.exitReason === 'liquidation') && t.filledOrders === t.totalOrders).length,
    lossOverPlanned: dca.filter(lostMoreThanPlanned).length,
  };
}

function gridDetailOf(trades: readonly BacktestTrade[]): GridDetail {
  const grid = trades.filter((t) => t.strategy === 'grid');
  return {
    byExitReason: countBy(grid, (t) => t.exitReason),
    cyclesTotal: grid.reduce((acc, t) => acc + t.cycles, 0),
    lossOverPlanned: grid.filter(lostMoreThanPlanned).length,
  };
}

function breakoutDetailOf(trades: readonly BacktestTrade[], orders: BreakoutOrderCounts | undefined): BreakoutDetail {
  const breakout = trades.filter((t) => t.strategy === 'breakout');
  return {
    byExitReason: countBy(breakout, (t) => t.exitReason),
    lossOverPlanned: breakout.filter(lostMoreThanPlanned).length,
    orders: orders ?? { placed: 0, filled: 0, expired: 0, cancelledGap: 0 },
  };
}

/** Resume el resultado del motor: métricas (totales y por grupo), señales, planes y detalle por estrategia. */
function summarize(result: RunResult, spec: RunSpec, configs: StudyConfigs): RunSummary {
  const opts: Omit<MetricsOptions, 'equity'> = {
    startCapital: configs.backtest.fixedCapital,
    minTradesForSignificance: configs.backtest.minTradesForSignificance,
  };
  return {
    params: {
      strategies: spec.strategies,
      symbols: spec.symbols,
      dcaTakeProfitPct: spec.configs.dca.takeProfitPct,
      gridRangeCandles: spec.configs.grid.rangeCandles,
    },
    capitalMode: spec.capitalMode,
    period: spec.period,
    metrics: {
      all: computeMetrics(result.trades, { ...opts, equity: result.equity }),
      byStrategy: groupMetrics(result.trades, 'strategy', opts),
      bySymbol: groupMetrics(result.trades, 'symbol', opts),
      byStrategySymbol: groupMetrics(result.trades, 'strategy_symbol', opts),
    },
    signals: countSignals(result.signals),
    noSetups: result.noSetups,
    planStats: result.planStats,
    dcaDetail: dcaDetailOf(result.trades),
    gridDetail: gridDetailOf(result.trades),
    ...(spec.strategies.includes('breakout') ? { breakoutDetail: breakoutDetailOf(result.trades, result.dataNotes.breakoutOrders) } : {}),
    endReason: result.endReason,
    finalCapital: result.finalCapital,
    ladderStages: result.ladder?.stages ?? null,
    stageDrawdownWouldPauseAt: result.stageDrawdownWouldPauseAt,
    fixedCapital: configs.backtest.fixedCapital,
    stageDrawdownPause: configs.risk.stageDrawdownPause,
    dataNotes: result.dataNotes,
    trades: result.trades,
    equity: result.equity,
  };
}

/** Qué cambia entre una corrida y otra del estudio. */
interface RunOptions {
  strategies: readonly StudyStrategy[];
  period: Period;
  capitalMode: RunSpec['capitalMode'];
  costs: Costs;
  dcaTakeProfitPct: number;
  gridRangeCandles: number;
}

function runOnce(data: BacktestData, request: StudyRequest, configs: StudyConfigs, options: RunOptions): RunSummary {
  const spec: RunSpec = {
    period: options.period,
    strategies: options.strategies,
    symbols: request.symbols,
    configs: {
      grid: { ...configs.grid, rangeCandles: options.gridRangeCandles },
      dca: { ...configs.dca, takeProfitPct: options.dcaTakeProfitPct },
      risk: configs.risk,
      breakout: configs.breakout,
    },
    costs: options.costs,
    capitalMode: options.capitalMode,
    account: { fixedCapital: configs.backtest.fixedCapital, ladderStages: configs.backtest.ladderStages },
  };
  return summarize(runBacktest(data, spec), spec, configs);
}

/** Corrida suelta: la corrida con los costos normales y, aparte, la misma con los costos de estrés (×`stressCostMultiplier`). */
export type SingleRun = RunSummary & { costsX2: RunSummary };

/**
 * Una sola corrida sobre `[from, to)` con la configuración dada (modo `single`): sirve para depurar y para mirar un caso.
 * Los parámetros `--dca-tp` / `--dca-orders` / `--grid-range` etc. ya vienen aplicados en `configs`. Corre también con los costos
 * de estrés (`backtest.stressCostMultiplier`, como la validación del estudio) y los devuelve en `costsX2`.
 */
export function runSingle(
  data: BacktestData,
  request: StudyRequest,
  configs: StudyConfigs,
  capitalMode: RunSpec['capitalMode'],
): SingleRun {
  const options: RunOptions = {
    strategies: request.strategies,
    period: { from: request.from, to: request.to },
    capitalMode,
    costs: costsOf(configs),
    dcaTakeProfitPct: configs.dca.takeProfitPct,
    gridRangeCandles: configs.grid.rangeCandles,
  };
  const costsX2 = runOnce(data, request, configs, { ...options, costs: scaleCosts(options.costs, configs.backtest.stressCostMultiplier) });
  return { ...runOnce(data, request, configs, options), costsX2 };
}

/** Elige el valor del parámetro: corre cada candidato (fijo, solo la estrategia) y aplica la meseta. */
function optimize(
  candidates: readonly number[],
  defaultValue: number,
  minTrades: number,
  runWith: (value: number) => Metrics,
): { rows: OptimizationRow[]; chosen: number; lowSample: boolean } {
  const results = candidates.map((value) => ({ value, metrics: runWith(value) }));
  const choice = choosePlateau(
    results.map((r) => ({ value: r.value, n: r.metrics.n, expectancyUsdt: r.metrics.expectancyUsdt })),
    defaultValue,
    minTrades,
  );
  const rows = results.map((r, i) => ({
    ...r,
    plateauScore: choice.scores[i] ?? 0,
    eligible: r.metrics.n >= minTrades,
  }));
  return { rows, chosen: choice.chosen, lowSample: choice.lowSample };
}

/** El valor por defecto de la config si es candidato; si no, el primer candidato (el elegido siempre sale de la lista). */
function defaultOf(candidates: readonly number[], configValue: number): number {
  return candidates.includes(configValue) ? configValue : (candidates[0] ?? configValue);
}

/** Métricas de la optimización de una estrategia con el valor elegido (el breakout: su única corrida). */
function optimizationMetrics(strategy: StudyStrategy, study: Pick<StudyResult, 'optimization'>): Metrics | undefined {
  if (strategy === 'breakout') return study.optimization.breakout?.run.metrics.all;
  const rows = strategy === 'dca' ? study.optimization.dca : study.optimization.grid;
  const chosen = strategy === 'dca' ? study.optimization.chosen.dca : study.optimization.chosen.grid;
  return rows.find((r) => r.value === chosen)?.metrics;
}

/** Métricas de una corrida continua, con el drawdown del patrimonio valuado al mercado (como `--mode single`). */
function fullPeriodMetrics(run: RunSummary): FullPeriodMetrics {
  const m = run.metrics.all;
  return { n: m.n, winRate: m.winRate, expectancyUsdt: m.expectancyUsdt, expectancyR: m.expectancyR, maxDrawdownPct: m.maxDrawdownPct };
}

/** Todo el período del breakout: una corrida continua sobre `[from, to)` (base y x2), igual que la referencia del DCA. */
function breakoutFullPeriodOf(base: RunSummary, costsX2: RunSummary): BreakoutFullPeriod {
  return {
    base: fullPeriodMetrics(base),
    costsX2: fullPeriodMetrics(costsX2),
    orders: base.breakoutDetail?.orders ?? { placed: 0, filled: 0, expired: 0, cancelledGap: 0 },
    trades: base.trades,
  };
}

function approve(strategy: StudyStrategy, study: Pick<StudyResult, 'optimization' | 'validation'>, configs: BacktestConfig): Approval {
  const validation = study.validation[strategy]?.base.metrics.all;
  const optimization = optimizationMetrics(strategy, study);
  const trades = (optimization?.n ?? 0) + (validation?.n ?? 0);
  const expectancyPositive = (validation?.expectancyUsdt ?? 0) > 0;
  const drawdownBelowMax =
    (optimization?.maxDrawdownPct ?? 1) < configs.maxDrawdownForApproval && (validation?.maxDrawdownPct ?? 1) < configs.maxDrawdownForApproval;
  const minTrades = trades >= configs.minTradesForApproval;
  return { expectancyPositive, drawdownBelowMax, minTrades, trades, pass: expectancyPositive && drawdownBelowMax && minTrades };
}

/**
 * Estudio completo (sección 7 del diseño): optimización en el tramo viejo, validación única en el nuevo (con costos normales y ×2),
 * corrida de la escalera sobre todo el período y aprobación por estrategia.
 * @throws RangeError si el período es demasiado corto para el corte 70/30.
 * @throws Error si falta el dato de un par (lo lanza el motor).
 */
export function runStudy(data: BacktestData, request: StudyRequest, configs: StudyConfigs): StudyResult {
  const { backtest } = configs;
  const split = splitPeriod({ from: request.from, to: request.to }, backtest.optimizationFraction);
  const costs = costsOf(configs);
  const stressCosts = scaleCosts(costs, backtest.stressCostMultiplier);
  const base = (strategies: readonly StudyStrategy[], period: Period, dca: number, grid: number): RunOptions => ({
    strategies,
    period,
    capitalMode: 'fixed',
    costs,
    dcaTakeProfitPct: dca,
    gridRangeCandles: grid,
  });
  const hasDca = request.strategies.includes('dca');
  const hasGrid = request.strategies.includes('grid');
  const hasBreakout = request.strategies.includes('breakout');
  const run = (options: RunOptions): RunSummary => runOnce(data, request, configs, options);

  const dcaDefault = defaultOf(backtest.dcaTakeProfitCandidates, configs.dca.takeProfitPct);
  const gridDefault = defaultOf(backtest.gridRangeCandidates, configs.grid.rangeCandles);
  const dcaOpt = hasDca
    ? optimize(backtest.dcaTakeProfitCandidates, dcaDefault, backtest.minTradesForSignificance, (tp) =>
        run(base(['dca'], split.optimization, tp, gridDefault)).metrics.all,
      )
    : { rows: [], chosen: null, lowSample: false };
  const gridOpt = hasGrid
    ? optimize(backtest.gridRangeCandidates, gridDefault, backtest.minTradesForSignificance, (range) =>
        run(base(['grid'], split.optimization, dcaDefault, range)).metrics.all,
      )
    : { rows: [], chosen: null, lowSample: false };
  // Sin candidatos: una sola corrida en el tramo de optimización, con la temporalidad de la config.
  const breakoutOptions = base(['breakout'], split.optimization, dcaDefault, gridDefault);
  const breakoutOpt: BreakoutOptimization | undefined = hasBreakout
    ? { timeframe: configs.breakout.timeframe, run: run(breakoutOptions), costsX2: run({ ...breakoutOptions, costs: stressCosts }) }
    : undefined;
  const dcaTp = dcaOpt.chosen ?? dcaDefault;
  const gridRange = gridOpt.chosen ?? gridDefault;

  const validateOne = (strategy: StudyStrategy): { base: RunSummary; costsX2: RunSummary } => {
    const options = base([strategy], split.validation, dcaTp, gridRange);
    return { base: run(options), costsX2: run({ ...options, costs: stressCosts }) };
  };
  const validation: StudyResult['validation'] = {
    ...(hasDca ? { dca: validateOne('dca') } : {}),
    ...(hasGrid ? { grid: validateOne('grid') } : {}),
    ...(hasBreakout ? { breakout: validateOne('breakout') } : {}),
    ...(request.strategies.length > 1 ? { combined: run(base(request.strategies, split.validation, dcaTp, gridRange)) } : {}),
  };
  // Todo el período del breakout: una corrida continua (no suma variantes; no hay parámetros elegidos).
  const fullOptions = base(['breakout'], { from: request.from, to: request.to }, dcaTp, gridRange);
  const fullBreakout = hasBreakout ? { base: run(fullOptions), costsX2: run({ ...fullOptions, costs: stressCosts }) } : undefined;
  const ladder = run({ ...base(request.strategies, { from: request.from, to: request.to }, dcaTp, gridRange), capitalMode: 'ladder' });

  const partial = {
    optimization: {
      dca: dcaOpt.rows,
      grid: gridOpt.rows,
      chosen: { dca: dcaOpt.chosen, grid: gridOpt.chosen, lowSample: { dca: dcaOpt.lowSample, grid: gridOpt.lowSample } },
      ...(breakoutOpt === undefined ? {} : { breakout: breakoutOpt }),
    },
    validation,
  };
  return {
    split,
    ...partial,
    ladder,
    ...(fullBreakout === undefined ? {} : { breakoutFullPeriod: breakoutFullPeriodOf(fullBreakout.base, fullBreakout.costsX2) }),
    approval: {
      ...(hasDca ? { dca: approve('dca', partial, backtest) } : {}),
      ...(hasGrid ? { grid: approve('grid', partial, backtest) } : {}),
      ...(hasBreakout ? { breakout: approve('breakout', partial, backtest) } : {}),
    },
  };
}
