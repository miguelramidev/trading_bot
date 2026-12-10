// Motor del backtest (TB-16, docs/design/TB-16-backtest.md sección 6): recorre las velas de 1h del período y simula la cuenta con las
// mismas funciones que usa el bot (`advise`, `shouldCloseGrid`, `shouldCloseDca`) y los simuladores de posición.
// Sin mirar el futuro (regla 5): lo decidido al cierre T de una vela se ejecuta en la apertura de la siguiente, y en T solo se pasan
// ventanas de velas cerradas hasta T y la última tasa de funding liquidada hasta T. Determinista: sin reloj, azar ni red (los datos
// ya vienen cargados por `data.ts`). Montos en USDT; tiempos en ms UTC.
import type { BacktestConfig } from '../config/backtest.js';
import type { DcaConfig } from '../config/dca.js';
import type { GridConfig } from '../config/grid.js';
import { defaultMarketConfig } from '../config/market.js';
import type { RiskConfig } from '../config/risk.js';
import { INTERVAL_MS, type Candle, type FundingRateRow } from '../exchange/types.js';
import { at } from '../indicators/guards.js';
import type { ClosedTrade, EquityPoint, SignalEvent } from '../metrics/index.js';
import { lastClosedDailyIndex } from '../regime/daily-trend.js';
import type { RegimeReading } from '../regime/detector.js';
import { advise, type Advice } from '../signals/index.js';
import { shouldCloseDca, type DailyTrendReading, type DcaPlan } from '../strategies/dca/index.js';
import { shouldCloseGrid, type GridPlan } from '../strategies/grid-neutral/index.js';
import {
  createAccount,
  pauseAccount,
  recordClosedTrade,
  riskStateOf,
  signalCapital,
  type Account,
  type AccountRules,
  type CapitalMode,
  type StageRecord,
} from './account.js';
import type { BacktestData, SymbolData } from './data.js';
import { applyDcaFunding, closeDcaAtClose, closeDcaAtOpen, markDcaToMarket, openDca, stepDca } from './dca-sim.js';
import { applyGridFunding, closeGridAtClose, closeGridAtOpen, markGridToMarket, openGrid, stepGrid } from './grid-sim.js';
import type { ClosedPosition, Costs, ExitReason, FundingCharge, Position, SimCandle, StepResult } from './types.js';

const H1 = INTERVAL_MS['1h'];
const H4 = INTERVAL_MS['4h'];

/** Qué correr: período `[from, to)` (las velas anteriores a `from` solo son historia), pares, estrategias, configuración y costos. */
export interface RunSpec {
  period: { from: number; to: number };
  /** Se evalúan en este orden. */
  strategies: readonly ('grid' | 'dca')[];
  /** Orden de evaluación de los pares. */
  symbols: readonly string[];
  /** Con el TP o el rango de la corrida ya aplicados. */
  configs: { grid: GridConfig; dca: DcaConfig; risk: RiskConfig };
  /** Costos de ejecución de los simuladores (en la corrida ×2 llegan multiplicados; los planes usan los de `configs`). */
  costs: Costs;
  capitalMode: CapitalMode;
  account: Pick<BacktestConfig, 'fixedCapital' | 'ladderStages'>;
  /** Tamaño de las ventanas que ve `advise`. Por defecto `market.historyCandles`, como en vivo. */
  historyCandles?: number;
}

/** Operación cerrada del backtest: lo que pide `metrics/` más el detalle de órdenes para el informe. */
export interface BacktestTrade extends ClosedTrade {
  /** Precio de salida, con el deslizamiento. */
  exitPrice: number;
  /** DCA: órdenes llenas (base incluida). Grid: llenados. */
  filledOrders: number;
  /** DCA: base + órdenes DCA del plan. Grid: cantidad de grillas. */
  totalOrders: number;
  /** Grid: ciclos. DCA: 0. */
  cycles: number;
}

/** Planes de las señales tomadas: cuántas grillas / órdenes DCA y cuántos con el mínimo de la configuración. */
export interface PlanStats {
  gridsHistogram: Record<number, number>;
  gridsAtMin: number;
  dcaOrderCountHistogram: Record<number, number>;
  dcaAtMin: number;
}

/** Por qué terminó la corrida. */
export type RunEndReason = 'end_of_data' | 'paused' | 'goal_reached';

/** Resultado de una corrida. */
export interface RunResult {
  trades: BacktestTrade[];
  /** Una por evaluación con setup (y los huecos saltados). */
  signals: SignalEvent[];
  /**
   * Evaluaciones con régimen de tendencia que la tendencia diaria frenó, por código (`daily_trend_against`, `daily_trend_none`,
   * `daily_trend_no_data`). No son señales: no suman a `signals`. Se cuenta una por vela de 1h con retroceso encontrado (el filtro se
   * mira con el setup ya armado), así que una misma oportunidad puede contar varias horas seguidas.
   */
  noSetups: Record<string, number>;
  /** Un punto por vela de 1h (al cierre): capital realizado menos depósitos más resultado no realizado. */
  equity: EquityPoint[];
  planStats: PlanStats;
  endReason: RunEndReason;
  /** Capital realizado al terminar (con los depósitos de la escalera). */
  finalCapital: number;
  /** Solo en la escalera. */
  ladder?: { stages: StageRecord[] };
  /** Corrida fija: cierre en que la caída habría pausado el bot (no se pausa). `null` si nunca. */
  stageDrawdownWouldPauseAt: number | null;
  dataNotes: {
    /** Filas de funding sin `markPrice` que usaron la apertura de la vela de 1h, por par. */
    fundingMarkFallbacks: Record<string, number>;
    /** Entradas programadas que no se pudieron abrir (base en 0, vela faltante o fin del período). */
    entriesDropped: number;
  };
}

interface OpenPosition {
  position: Position;
  capitalAtOpen: number;
}

/** Estado por par que avanza con el tiempo (punteros sobre sus arreglos; nunca se mira más allá de T). */
interface Cursor {
  data: SymbolData;
  /** Índice de la próxima vela de 1h por procesar. */
  next: number;
  /** Vela de 1h que empieza en `t`, si existe, y su índice. */
  current: Candle | undefined;
  index: number;
  /** Última vela de 1h procesada. */
  lastCandle: Candle | undefined;
  /** Cantidad de velas de 4h cerradas hasta T. */
  closed4h: number;
  /** Próxima fila de funding por aplicar. */
  fundingNext: number;
  /** Índice de la última fila de funding con `fundingTime <= T` (-1 si no hay). */
  rateIndex: number;
  fundingFallbacks: number;
}

/** Estado mutable de una corrida (solo adentro del motor). */
interface RunState {
  account: Account;
  open: Map<string, OpenPosition>;
  /** Cierres decididos en T para la apertura siguiente, por par. */
  closes: Map<string, ExitReason>;
  entries: { symbol: string; plan: GridPlan | DcaPlan; capital: number }[];
  trades: BacktestTrade[];
  signals: SignalEvent[];
  noSetups: Record<string, number>;
  equity: EquityPoint[];
  planStats: PlanStats;
  entriesDropped: number;
}

interface Ctx {
  spec: RunSpec;
  history: number;
  rules: AccountRules;
  cursors: Map<string, Cursor>;
  state: RunState;
}

function isGridPlan(plan: GridPlan | DcaPlan): plan is GridPlan {
  return 'grids' in plan;
}

// --- Despacho por estrategia sobre la unión `Position` ---

function stepPosition(position: Position, candle: SimCandle, costs: Costs): StepResult<Position> {
  return position.strategy === 'dca' ? stepDca(position, candle, costs) : stepGrid(position, candle, costs);
}

function fundPosition(position: Position, charge: FundingCharge): Position {
  return position.strategy === 'dca' ? applyDcaFunding(position, charge) : applyGridFunding(position, charge);
}

function closeAtOpen(position: Position, candle: SimCandle, reason: ExitReason, costs: Costs): ClosedPosition {
  return position.strategy === 'dca' ? closeDcaAtOpen(position, candle, reason, costs) : closeGridAtOpen(position, candle, reason, costs);
}

function closeAtClose(position: Position, candle: SimCandle, reason: ExitReason, costs: Costs): ClosedPosition {
  return position.strategy === 'dca' ? closeDcaAtClose(position, candle, reason, costs) : closeGridAtClose(position, candle, reason, costs);
}

function markToMarket(position: Position, price: number): number {
  return position.strategy === 'dca' ? markDcaToMarket(position, price) : markGridToMarket(position, price);
}

// --- Registro de lo que pasa ---

/** Registra una posición cerrada: la pasa a `BacktestTrade`, actualiza la cuenta y libera el par. */
function recordClosed(ctx: Ctx, closed: ClosedPosition, capitalAtOpen: number): void {
  const { state, rules } = ctx;
  state.trades.push({ ...closed, id: `${closed.symbol}-${closed.strategy}-${closed.openedAt}`, capitalAtOpen, taken: true });
  state.open.delete(closed.symbol);
  state.account = recordClosedTrade(state.account, closed, rules);
}

function countPlan(ctx: Ctx, plan: GridPlan | DcaPlan): void {
  const { planStats } = ctx.state;
  if (isGridPlan(plan)) {
    planStats.gridsHistogram[plan.grids] = (planStats.gridsHistogram[plan.grids] ?? 0) + 1;
    if (plan.grids === ctx.spec.configs.grid.minGrids) planStats.gridsAtMin += 1;
    return;
  }
  planStats.dcaOrderCountHistogram[plan.dcaOrderCount] = (planStats.dcaOrderCountHistogram[plan.dcaOrderCount] ?? 0) + 1;
  if (plan.dcaOrderCount === ctx.spec.configs.dca.minDcaOrders) planStats.dcaAtMin += 1;
}

/** Registra el resultado de `advise` y, si es una señal aprobada, deja la entrada programada para la apertura siguiente. */
function handleAdvice(ctx: Ctx, advice: Advice, symbol: string, strategy: 'grid' | 'dca', T: number): void {
  const { state } = ctx;
  if (advice.kind === 'none') {
    if (advice.code.startsWith('daily_trend_')) state.noSetups[advice.code] = (state.noSetups[advice.code] ?? 0) + 1;
    return;
  }
  if (advice.kind === 'signal') {
    state.signals.push({ t: T, strategy, symbol, outcome: 'taken' });
    state.entries.push({ symbol, plan: advice.plan, capital: signalCapital(state.account) });
    countPlan(ctx, advice.plan);
    return;
  }
  const outcome = advice.kind === 'strategy_rejected' ? 'strategy_rejected' : 'risk_rejected';
  state.signals.push({ t: T, strategy, symbol, outcome, code: advice.code });
  if (advice.kind === 'risk_rejected' && advice.pause === true) state.account = pauseAccount(state.account);
}

// --- Acciones programadas en la apertura de t ---

function runScheduledCloses(ctx: Ctx): void {
  const { state, spec } = ctx;
  for (const [symbol, reason] of [...state.closes]) {
    const candle = ctx.cursors.get(symbol)?.current;
    const open = state.open.get(symbol);
    if (candle === undefined) continue;
    state.closes.delete(symbol);
    if (open !== undefined) recordClosed(ctx, closeAtOpen(open.position, candle, reason, spec.costs), open.capitalAtOpen);
  }
}

function openEntry(ctx: Ctx, plan: GridPlan | DcaPlan, candle: Candle, filters: SymbolData['filters']): Position | null {
  if (isGridPlan(plan)) return openGrid(plan, candle);
  try {
    return openDca(plan, candle, ctx.spec.costs, filters, ctx.spec.configs.risk.maintenanceMarginRate);
  } catch (error) {
    if (error instanceof RangeError) return null; // la base queda en cantidad 0: la entrada no se puede abrir
    throw error;
  }
}

function runScheduledEntries(ctx: Ctx): void {
  const { state } = ctx;
  const entries = state.entries.splice(0);
  for (const entry of entries) {
    const cursor = ctx.cursors.get(entry.symbol);
    const candle = cursor?.current;
    const position = cursor === undefined || candle === undefined ? null : openEntry(ctx, entry.plan, candle, cursor.data.filters);
    if (position === null) {
      state.entriesDropped += 1;
      continue;
    }
    state.open.set(entry.symbol, { position, capitalAtOpen: entry.capital });
  }
}

// --- Funding ---

/** Precio de marca de una fila: el suyo, o la apertura de la vela de 1h de esa hora (se cuenta en `fundingFallbacks`). */
function markPriceOf(cursor: Cursor, row: FundingRateRow): number {
  if (row.markPrice !== null) return row.markPrice;
  cursor.fundingFallbacks += 1;
  const hourStart = Math.floor(row.fundingTime / H1) * H1;
  const candle = cursor.data.candles1h.find((c) => c.openTime === hourStart) ?? cursor.current;
  return candle === undefined ? NaN : candle.open;
}

/** Aplica las filas con `fundingTime < T` que no se aplicaron, a la posición abierta que ya existía en ese momento. */
function runFunding(ctx: Ctx, cursor: Cursor, T: number): void {
  const rows = cursor.data.funding;
  for (;;) {
    const row = rows[cursor.fundingNext];
    if (row === undefined || row.fundingTime >= T) return;
    cursor.fundingNext += 1;
    const open = ctx.state.open.get(cursor.data.symbol);
    if (open === undefined || row.fundingTime < open.position.openedAt) continue;
    const markPrice = markPriceOf(cursor, row);
    ctx.state.open.set(cursor.data.symbol, { ...open, position: fundPosition(open.position, { rate: row.fundingRate, markPrice }) });
  }
}

// --- Avance de la vela ---

function stepOpenPosition(ctx: Ctx, cursor: Cursor, candle: Candle): void {
  const open = ctx.state.open.get(cursor.data.symbol);
  if (open === undefined) return;
  const result = stepPosition(open.position, candle, ctx.spec.costs);
  if ('closed' in result) recordClosed(ctx, result.closed, open.capitalAtOpen);
  else ctx.state.open.set(cursor.data.symbol, { ...open, position: result.position });
}

/** Capital realizado menos depósitos más el resultado no realizado de lo abierto, a precio de cierre de la última vela de cada par. */
function equityNow(ctx: Ctx): number {
  let unrealized = 0;
  for (const [symbol, open] of ctx.state.open) {
    const last = ctx.cursors.get(symbol)?.lastCandle;
    if (last !== undefined) unrealized += markToMarket(open.position, last.close);
  }
  return ctx.state.account.realizedCapital - ctx.state.account.depositsUsdt + unrealized;
}

/** Deja el cursor listo para la vela que empieza en `t`: la vela actual, el funding hasta T y las velas de 4h cerradas hasta T. */
function advanceCursor(cursor: Cursor, t: number): void {
  const { candles1h, candles4h, funding } = cursor.data;
  const T = t + H1;
  while ((candles1h[cursor.next]?.openTime ?? t) < t) cursor.next += 1;
  const candle = candles1h[cursor.next];
  cursor.current = candle?.openTime === t ? candle : undefined;
  cursor.index = cursor.next;
  if (cursor.current !== undefined) cursor.lastCandle = cursor.current;
  while ((candles4h[cursor.closed4h]?.openTime ?? Infinity) + H4 <= T) cursor.closed4h += 1;
  while ((funding[cursor.rateIndex + 1]?.fundingTime ?? Infinity) <= T) cursor.rateIndex += 1;
}

// --- Decisiones en T, con datos hasta T ---

/** ¿La estrategia mira este régimen? Si no, `advise` devolvería "sin setup": no cuenta ni se evalúa. */
function strategyApplies(strategy: 'grid' | 'dca', regime: RegimeReading['confirmed']): boolean {
  if (strategy === 'grid') return regime === 'lateral';
  return regime === 'tendencia_alcista' || regime === 'tendencia_bajista';
}

/** Última lectura de régimen y si la última vela de 4h cerrada es la del último cierre de 4h (si no, hay un hueco de 4h). */
function latestRegime(cursor: Cursor, T: number): { reading: RegimeReading; fresh: boolean } | undefined {
  const { candles4h, regimes } = cursor.data;
  const last = candles4h[cursor.closed4h - 1];
  const reading = regimes[cursor.closed4h - 1];
  if (last === undefined || reading === undefined) return undefined;
  return { reading, fresh: last.openTime + H4 === Math.floor(T / H4) * H4 };
}

/** Tendencia diaria en T: la lectura del último día cerrado hasta T (a las 00:00 UTC exactas cuenta el día que acaba de cerrar), `sin_datos` si no hay. */
function dailyTrendAtInstant(data: SymbolData, T: number): DailyTrendReading {
  const index = lastClosedDailyIndex(data.candles1d, T);
  return data.dailyTrends[index] ?? 'sin_datos';
}

function windowStart(starts: readonly number[], end: number, history: number): { from: number; crossesGap: boolean } {
  const from = Math.max(0, end - history + 1);
  return { from, crossesGap: (starts[end] ?? 0) > from };
}

/** Programa el cierre de la posición abierta del par si `shouldCloseGrid` / `shouldCloseDca` lo recomienda (en cierres de 4h). */
function scheduleCloseSignal(ctx: Ctx, cursor: Cursor, T: number): void {
  const { state, spec } = ctx;
  const symbol = cursor.data.symbol;
  const open = state.open.get(symbol);
  const latest = latestRegime(cursor, T);
  if (open === undefined || state.closes.has(symbol) || latest === undefined || !latest.fresh || T % H4 !== 0) return;
  const { position } = open;
  if (position.strategy === 'dca') {
    if (shouldCloseDca(position.side, latest.reading, spec.configs.dca).close) state.closes.set(symbol, 'close_signal');
    return;
  }
  const last = cursor.closed4h - 1;
  const tailFrom = Math.max(cursor.data.starts4h[last] ?? 0, last - ctx.history + 1);
  const plan = { lowerPrice: at(position.levels, 0), upperPrice: at(position.levels, position.levels.length - 1) };
  const decision = shouldCloseGrid(plan, cursor.data.candles4h.slice(tailFrom, last + 1), spec.configs.grid);
  if (decision.close) state.closes.set(symbol, decision.code);
}

/** Evalúa una estrategia en un par en T: gate de régimen y huecos, ventanas cortadas en T, y `advise`. */
function evaluate(ctx: Ctx, cursor: Cursor, strategy: 'grid' | 'dca', T: number): void {
  const { data } = cursor;
  const latest = latestRegime(cursor, T);
  const candle = cursor.current;
  if (latest === undefined || candle === undefined) return;
  if (strategy === 'grid' && T % H4 !== 0) return; // el Grid se evalúa solo en los cierres de 4h
  if (!strategyApplies(strategy, latest.reading.confirmed)) return;

  const w4 = windowStart(data.starts4h, cursor.closed4h - 1, ctx.history);
  const w1 = windowStart(data.starts1h, cursor.index, ctx.history);
  const crossesGap = !latest.fresh || w4.crossesGap || (strategy === 'dca' && w1.crossesGap);
  if (crossesGap) {
    ctx.state.signals.push({ t: T, strategy, symbol: data.symbol, outcome: 'skipped_gap' });
    return;
  }
  const lastRate = data.funding[cursor.rateIndex]?.fundingRate ?? 0; // atajo: sin fila liquidada en la ventana de carga, funding 0 (optimista), solo al inicio de la historia
  const openBots = ctx.state.open.size + ctx.state.entries.length;
  // La pausa del Grid (`enabled: false`, TB-28) elige qué estrategia emite señales en vivo y con `--strategy all`.
  // Si el backtest llega acá con el Grid es porque se pidió explícitamente: se estudia aunque esté pausado.
  const configs = strategy === 'grid' ? { ...ctx.spec.configs, grid: { ...ctx.spec.configs.grid, enabled: true } } : ctx.spec.configs;
  const advice = advise({
    strategy,
    candles1h: data.candles1h.slice(w1.from, cursor.index + 1),
    candles4h: data.candles4h.slice(w4.from, cursor.closed4h),
    regime: latest.reading,
    dailyTrend: dailyTrendAtInstant(data, T),
    fundingRate: lastRate,
    filters: data.filters,
    capital: signalCapital(ctx.state.account),
    riskState: riskStateOf(ctx.state.account, openBots, T),
    configs,
  });
  handleAdvice(ctx, advice, data.symbol, strategy, T);
}

function runDecisions(ctx: Ctx, T: number): void {
  for (const symbol of ctx.spec.symbols) {
    const cursor = ctx.cursors.get(symbol);
    if (cursor === undefined || cursor.current === undefined) continue;
    scheduleCloseSignal(ctx, cursor, T);
    for (const strategy of ctx.spec.strategies) {
      const occupied = ctx.state.open.has(symbol) || ctx.state.entries.some((e) => e.symbol === symbol);
      if (ctx.state.account.status !== 'active' || occupied) break;
      evaluate(ctx, cursor, strategy, T);
    }
  }
}

// --- Corrida ---

function newCursor(data: SymbolData, from: number): Cursor {
  const fundingNext = data.funding.findIndex((row) => row.fundingTime >= from);
  return {
    data,
    next: 0,
    current: undefined,
    index: -1,
    lastCandle: undefined,
    closed4h: 0,
    fundingNext: fundingNext === -1 ? data.funding.length : fundingNext,
    rateIndex: -1,
    fundingFallbacks: 0,
  };
}

/** Todas las aperturas de 1h del período en las que algún par tiene vela, en orden. */
function timeGrid(cursors: Iterable<Cursor>, period: RunSpec['period']): number[] {
  const times = new Set<number>();
  for (const { data } of cursors) {
    for (const candle of data.candles1h) if (candle.openTime >= period.from && candle.openTime < period.to) times.add(candle.openTime);
  }
  return [...times].sort((a, b) => a - b);
}

/** Cierra lo que siga abierto al cierre de la última vela de cada par, a mercado (`end_of_data`). */
function closeRemaining(ctx: Ctx): void {
  for (const [symbol, open] of [...ctx.state.open]) {
    const last = ctx.cursors.get(symbol)?.lastCandle;
    if (last === undefined) throw new Error(`Posición abierta de ${symbol} sin ninguna vela procesada.`);
    recordClosed(ctx, closeAtClose(open.position, last, 'end_of_data', ctx.spec.costs), open.capitalAtOpen);
  }
  ctx.state.entriesDropped += ctx.state.entries.splice(0).length;
}

function newState(spec: RunSpec, rules: AccountRules): RunState {
  return {
    account: createAccount(spec.capitalMode, rules, spec.period.from),
    open: new Map(),
    closes: new Map(),
    entries: [],
    trades: [],
    signals: [],
    noSetups: {},
    equity: [],
    planStats: { gridsHistogram: {}, gridsAtMin: 0, dcaOrderCountHistogram: {}, dcaAtMin: 0 },
    entriesDropped: 0,
  };
}

/** Procesa la vela que empieza en `t`. Devuelve el motivo de fin si la corrida termina acá. */
function processCandle(ctx: Ctx, t: number): RunEndReason | null {
  const T = t + H1;
  for (const cursor of ctx.cursors.values()) advanceCursor(cursor, t);
  runScheduledCloses(ctx);
  runScheduledEntries(ctx);
  for (const symbol of ctx.spec.symbols) {
    const cursor = ctx.cursors.get(symbol);
    if (cursor === undefined) continue;
    runFunding(ctx, cursor, T);
    if (cursor.current !== undefined) stepOpenPosition(ctx, cursor, cursor.current);
  }
  const goalReached = ctx.state.account.status === 'goal_reached';
  if (goalReached) closeRemaining(ctx);
  ctx.state.equity.push({ t: T, equityUsdt: equityNow(ctx) });
  if (goalReached) return 'goal_reached';
  runDecisions(ctx, T);
  const { account, open, entries } = ctx.state;
  return account.status === 'paused' && open.size === 0 && entries.length === 0 ? 'paused' : null;
}

/**
 * Corre el backtest sobre `[period.from, period.to)` con los datos ya cargados. Recorre las velas de 1h; en cada una: cierres y aperturas
 * programados en su apertura, funding, avance de las posiciones, patrimonio y decisiones en su cierre (que se ejecutan en la apertura
 * siguiente). Al terminar el período cierra lo abierto (`end_of_data`).
 * @throws Error si un par de `spec.symbols` no está en `data`.
 */
export function runBacktest(data: BacktestData, spec: RunSpec): RunResult {
  const rules: AccountRules = { ...spec.account, stageDrawdownPause: spec.configs.risk.stageDrawdownPause };
  const cursors = new Map<string, Cursor>();
  for (const symbol of spec.symbols) {
    const symbolData = data[symbol];
    if (symbolData === undefined) throw new Error(`Faltan los datos de ${symbol}.`);
    cursors.set(symbol, newCursor(symbolData, spec.period.from));
  }
  const ctx: Ctx = { spec, history: spec.historyCandles ?? defaultMarketConfig.historyCandles, rules, cursors, state: newState(spec, rules) };

  let endReason: RunEndReason = 'end_of_data';
  for (const t of timeGrid(cursors.values(), spec.period)) {
    const reason = processCandle(ctx, t);
    if (reason !== null) {
      endReason = reason;
      break;
    }
  }
  closeRemaining(ctx);

  const { state } = ctx;
  return {
    trades: state.trades,
    signals: state.signals,
    noSetups: state.noSetups,
    equity: state.equity,
    planStats: state.planStats,
    endReason,
    finalCapital: state.account.realizedCapital,
    ...(spec.capitalMode === 'ladder' ? { ladder: { stages: [...state.account.stages] } } : {}),
    stageDrawdownWouldPauseAt: state.account.stageDrawdownWouldPauseAt,
    dataNotes: {
      fundingMarkFallbacks: Object.fromEntries([...cursors].map(([symbol, cursor]) => [symbol, cursor.fundingFallbacks])),
      entriesDropped: state.entriesDropped,
    },
  };
}
