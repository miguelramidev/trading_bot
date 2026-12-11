// Motor del backtest (TB-16, docs/design/TB-16-backtest.md sección 6; breakout en TB-34, docs/design/TB-33-tendencia-y-breakout.md
// sección 6): recorre las velas de 1h del período y simula la cuenta con las mismas funciones que usa el bot (`advise`,
// `shouldCloseGrid`, `shouldCloseDca`) y los simuladores de posición (Grid, DCA y la operación directa del breakout).
// Sin mirar el futuro (regla 5): lo decidido al cierre T de una vela se ejecuta en la apertura de la siguiente, y en T solo se pasan
// ventanas de velas cerradas hasta T y la última tasa de funding liquidada hasta T. Determinista: sin reloj, azar ni red (los datos
// ya vienen cargados por `data.ts`). Montos en USDT; tiempos en ms UTC.
import type { BacktestConfig } from '../config/backtest.js';
import { defaultBreakoutConfig, type BreakoutConfig } from '../config/breakout.js';
import type { DcaConfig } from '../config/dca.js';
import type { GridConfig } from '../config/grid.js';
import { defaultMarketConfig } from '../config/market.js';
import type { RiskConfig } from '../config/risk.js';
import { INTERVAL_MS, type Candle, type FundingRateRow } from '../exchange/types.js';
import { at } from '../indicators/guards.js';
import type { ClosedTrade, EquityPoint, MetricsStrategy, SignalEvent } from '../metrics/index.js';
import type { ClosedResult } from '../risk/rules.js';
import { lastClosedDailyIndex } from '../regime/daily-trend.js';
import type { RegimeReading } from '../regime/detector.js';
import { advise, type Advice, type BreakoutSignalPlan, type SignalPlan } from '../signals/index.js';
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
import { applyDirectFunding, closeDirectAtClose, closeDirectAtOpen, markDirectToMarket, openDirect, stepDirect, stepDirectPending } from './direct-sim.js';
import type {
  ClosedPosition,
  Costs,
  DirectClosedPosition,
  DirectOrder,
  DirectPendingOrder,
  ExitReason,
  FundingCharge,
  Position,
  SimCandle,
} from './types.js';

const H1 = INTERVAL_MS['1h'];
const H4 = INTERVAL_MS['4h'];
const MS_PER_DAY = INTERVAL_MS['1d'];

/** Estrategias con bot de Binance: las que evalúa `evaluate` con el régimen de 4h. */
type BotStrategy = Extract<MetricsStrategy, 'grid' | 'dca'>;

/** Planes que arma el motor de 1h (sin la tendencia de 1h ni el grid de 1h, que usan el motor intradía). */
type EnginePlan = Exclude<SignalPlan, { kind: 'trend' | 'grid1h' }>;

/** Cierre de una posición simulada: con bot (DCA, Grid) o directa (breakout). */
type AnyClosedPosition = ClosedPosition | DirectClosedPosition;

/** Qué correr: período `[from, to)` (las velas anteriores a `from` solo son historia), pares, estrategias, configuración y costos. */
export interface RunSpec {
  period: { from: number; to: number };
  /** Se evalúan en este orden. */
  strategies: readonly MetricsStrategy[];
  /** Orden de evaluación de los pares. */
  symbols: readonly string[];
  /**
   * Con el TP o el rango de la corrida ya aplicados. `breakout` solo hace falta si `strategies` incluye el breakout; si falta se
   * usa `defaultBreakoutConfig` (su `timeframe` elige si se evalúa en los cierres de 4h o de 1d).
   */
  configs: { grid: GridConfig; dca: DcaConfig; risk: RiskConfig; breakout?: BreakoutConfig };
  /** Costos de ejecución de los simuladores (en la corrida ×2 llegan multiplicados; los planes usan los de `configs`). */
  costs: Costs;
  capitalMode: CapitalMode;
  account: Pick<BacktestConfig, 'fixedCapital' | 'ladderStages'>;
  /** Tamaño de las ventanas que ve `advise`. Por defecto `market.historyCandles`, como en vivo. */
  historyCandles?: number;
  /** Para el modo papel (TB-35): apagado por defecto; sin esto el resultado es el de siempre. */
  live?: LiveOptions;
}

/** Opciones del motor para recalcular una corrida en vivo (`tracking/replay.ts`). Cada una está apagada si falta. */
export interface LiveOptions {
  /** Guarda cada evaluación que no fue `none` (y cada hueco saltado) con su plan o motivo, en `RunResult.live.advice`. */
  recordAdvice?: boolean;
  /** No cierra lo abierto al terminar el período (`end_of_data`): lo devuelve en `RunResult.live`. */
  keepOpenAtEnd?: boolean;
}

/** Lo que `advise` devolvió y se guarda en vivo: todo menos `none` (sin setup), más el hueco de velas saltado. */
export type RecordedAdvice = Exclude<Advice<EnginePlan>, { kind: 'none' }> | { kind: 'skipped_gap' };

/** Una evaluación con setup en el cierre `t`, con el contexto de mercado en que se decidió. */
export interface LiveAdvice {
  /** Cierre de la vela de 1h (ms UTC): el `decided_at` de la señal. */
  t: number;
  symbol: string;
  strategy: MetricsStrategy;
  advice: RecordedAdvice;
  /** Régimen confirmado de 4h en `t`; `null` si el par aún no tiene lectura. */
  regime: RegimeReading['confirmed'] | null;
  dailyTrend: DailyTrendReading;
  /** Cierre de la vela de 1h en `t`. */
  decisionPrice: number;
}

/** Posición abierta al final del período (solo con `keepOpenAtEnd`). */
export interface LiveOpen {
  symbol: string;
  strategy: MetricsStrategy;
  position: Position;
  capitalAtOpen: number;
  /** Precio de llenado simulado de la base (DCA) o de la entrada (directa); `null` en el Grid. */
  entryPrice: number | null;
  /** Cierre T en que se decidió la señal que abrió la posición. */
  decidedAt: number;
  /** Cierre de la última vela de 1h procesada del par. */
  lastClose: number;
  /** Resultado neto no realizado a `lastClose` (sin la comisión de cierre). */
  unrealizedUsdt: number;
}

/** Cierre decidido en `decidedAt` que se ejecuta en la apertura siguiente. */
export interface LiveClose {
  symbol: string;
  reason: ExitReason;
  decidedAt: number;
}

/** Señal aprobada en `decidedAt` cuya entrada se ejecuta en la apertura siguiente. */
export interface LiveEntry {
  symbol: string;
  plan: EnginePlan;
  capital: number;
  decidedAt: number;
}

/** Entrada aprobada que no se pudo abrir (base en cantidad 0, vela faltante o fin del período). */
export interface DroppedEntry {
  symbol: string;
  strategy: MetricsStrategy;
  decidedAt: number;
}

/** Estado al final del período para el modo papel; presente solo si `RunSpec.live` está. */
export interface LiveState {
  advice: LiveAdvice[];
  open: LiveOpen[];
  scheduledEntries: LiveEntry[];
  scheduledCloses: LiveClose[];
  droppedEntries: DroppedEntry[];
  /** Resultados de las operaciones cerradas en el día UTC del último cierre (para las pérdidas seguidas del día). */
  todayResults: readonly ClosedResult[];
  realizedCapital: number;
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
  /** Solo con `RunSpec.live`: precio de llenado simulado de la base (DCA) o de la entrada (directa). Falta en el Grid. */
  entryPrice?: number;
  /** Solo con `RunSpec.live`: cierre T en que se decidió la señal (la clave de la señal); `openedAt` puede ser una vela posterior si faltó la de T. */
  decidedAt?: number;
}

/** Órdenes límite del breakout: cada una puesta termina llena, vencida o cancelada (las que quedan pendientes al final cuentan como vencidas). */
export interface BreakoutOrderCounts {
  placed: number;
  filled: number;
  expired: number;
  /** Canceladas porque una vela abrió en el stop o más allá antes del llenado (`gap_through_stop`). */
  cancelledGap: number;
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
    /** Solo si la corrida incluye el breakout. */
    breakoutOrders?: BreakoutOrderCounts;
  };
  /** Solo con `RunSpec.live`. */
  live?: LiveState;
}

interface OpenPosition {
  position: Position;
  /** Estrategia que abrió la posición (la del `BacktestTrade`); la de una posición directa es siempre el breakout. */
  strategy: MetricsStrategy;
  capitalAtOpen: number;
  /** Llenado simulado de la base (DCA) o de la entrada (directa); `null` en el Grid. */
  entryPrice: number | null;
  /** Cierre T en que se decidió la señal. */
  decidedAt: number;
}

/** Orden límite del breakout puesta y sin llenar: ocupa el único lugar del par igual que una posición. */
interface PendingEntry {
  order: DirectPendingOrder;
  capital: number;
  decidedAt: number;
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
  closes: Map<string, { reason: ExitReason; decidedAt: number }>;
  entries: LiveEntry[];
  /** Órdenes límite puestas y sin llenar, por par. */
  pending: Map<string, PendingEntry>;
  trades: BacktestTrade[];
  signals: SignalEvent[];
  noSetups: Record<string, number>;
  equity: EquityPoint[];
  planStats: PlanStats;
  entriesDropped: number;
  droppedEntries: DroppedEntry[];
  advice: LiveAdvice[];
  breakoutOrders: BreakoutOrderCounts;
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

function stepPosition(position: Position, candle: SimCandle, costs: Costs): { position: Position } | { closed: AnyClosedPosition } {
  if (position.strategy === 'dca') return stepDca(position, candle, costs);
  if (position.strategy === 'direct') return stepDirect(position, candle, costs);
  return stepGrid(position, candle, costs);
}

function fundPosition(position: Position, charge: FundingCharge): Position {
  if (position.strategy === 'dca') return applyDcaFunding(position, charge);
  if (position.strategy === 'direct') return applyDirectFunding(position, charge);
  return applyGridFunding(position, charge);
}

function closeAtOpen(position: Position, candle: SimCandle, reason: ExitReason, costs: Costs): AnyClosedPosition {
  if (position.strategy === 'dca') return closeDcaAtOpen(position, candle, reason, costs);
  if (position.strategy === 'direct') return closeDirectAtOpen(position, candle, reason, costs);
  return closeGridAtOpen(position, candle, reason, costs);
}

function closeAtClose(position: Position, candle: SimCandle, reason: ExitReason, costs: Costs): AnyClosedPosition {
  if (position.strategy === 'dca') return closeDcaAtClose(position, candle, reason, costs);
  if (position.strategy === 'direct') return closeDirectAtClose(position, candle, reason, costs);
  return closeGridAtClose(position, candle, reason, costs);
}

function markToMarket(position: Position, price: number): number {
  if (position.strategy === 'dca') return markDcaToMarket(position, price);
  if (position.strategy === 'direct') return markDirectToMarket(position, price);
  return markGridToMarket(position, price);
}

// --- Registro de lo que pasa ---

/** Pasa una posición cerrada a `BacktestTrade`, con la estrategia que la abrió. El R de una directa no se guarda: las métricas lo calculan con `riskUsdt`. */
function toTrade(closed: AnyClosedPosition, open: OpenPosition, withEntryPrice: boolean): BacktestTrade {
  const trade: BacktestTrade & { rMultiple?: number } = {
    ...closed,
    strategy: open.strategy,
    id: `${closed.symbol}-${open.strategy}-${closed.openedAt}`,
    capitalAtOpen: open.capitalAtOpen,
    taken: true,
    ...(withEntryPrice && open.entryPrice !== null ? { entryPrice: open.entryPrice } : {}),
    ...(withEntryPrice ? { decidedAt: open.decidedAt } : {}),
  };
  delete trade.rMultiple;
  return trade;
}

/** Registra una posición cerrada: la pasa a `BacktestTrade`, actualiza la cuenta y libera el par. */
function recordClosed(ctx: Ctx, closed: AnyClosedPosition, open: OpenPosition): void {
  const { state, rules, spec } = ctx;
  state.trades.push(toTrade(closed, open, spec.live !== undefined));
  state.open.delete(closed.symbol);
  state.account = recordClosedTrade(state.account, closed, rules);
}

/** Cuenta el plan de una señal con bot de Binance en el histograma de su estrategia (el breakout no tiene). */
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

/** Con `live.recordAdvice`, guarda la evaluación con el contexto de mercado en T (el plan y el motivo que el resto del motor descarta). */
function recordAdvice(ctx: Ctx, cursor: Cursor, advice: RecordedAdvice, strategy: MetricsStrategy, T: number): void {
  if (ctx.spec.live?.recordAdvice !== true) return;
  const candle = cursor.current; // runDecisions solo evalúa pares con la vela de T
  if (candle === undefined) return;
  ctx.state.advice.push({
    t: T,
    symbol: cursor.data.symbol,
    strategy,
    advice,
    regime: latestRegime(cursor, T)?.reading.confirmed ?? null,
    dailyTrend: dailyTrendAtInstant(cursor.data, T),
    decisionPrice: candle.close,
  });
}

/** Registra un hueco de velas saltado: cuenta como evaluación (no como señal). */
function skipGap(ctx: Ctx, cursor: Cursor, strategy: MetricsStrategy, T: number): void {
  ctx.state.signals.push({ t: T, strategy, symbol: cursor.data.symbol, outcome: 'skipped_gap' });
  recordAdvice(ctx, cursor, { kind: 'skipped_gap' }, strategy, T);
}

/** Registra el resultado de `advise` y, si es una señal aprobada, deja la entrada programada para la apertura siguiente. */
function handleAdvice(ctx: Ctx, cursor: Cursor, advice: Advice<EnginePlan>, strategy: MetricsStrategy, T: number): void {
  const { state } = ctx;
  const symbol = cursor.data.symbol;
  if (advice.kind === 'none') {
    if (advice.code.startsWith('daily_trend_')) state.noSetups[advice.code] = (state.noSetups[advice.code] ?? 0) + 1;
    return;
  }
  recordAdvice(ctx, cursor, advice, strategy, T);
  if (advice.kind === 'signal') {
    state.signals.push({ t: T, strategy, symbol, outcome: 'taken' });
    state.entries.push({ symbol, plan: advice.plan, capital: signalCapital(state.account), decidedAt: T });
    if (advice.plan.kind !== 'breakout') countPlan(ctx, advice.plan);
    return;
  }
  const outcome = advice.kind === 'strategy_rejected' ? 'strategy_rejected' : 'risk_rejected';
  state.signals.push({ t: T, strategy, symbol, outcome, code: advice.code });
  if (advice.kind === 'risk_rejected' && advice.pause === true) state.account = pauseAccount(state.account);
}

// --- Acciones programadas en la apertura de t ---

function runScheduledCloses(ctx: Ctx): void {
  const { state, spec } = ctx;
  for (const [symbol, { reason }] of [...state.closes]) {
    const candle = ctx.cursors.get(symbol)?.current;
    const open = state.open.get(symbol);
    if (candle === undefined) continue;
    state.closes.delete(symbol);
    if (open !== undefined) recordClosed(ctx, closeAtOpen(open.position, candle, reason, spec.costs), open);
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

/** La orden de entrada del breakout con la cantidad que ya calculó `risk/` al armar la señal (no se recalcula con el precio de llenado). */
function directOrderOf(plan: BreakoutSignalPlan, symbol: string, filters: SymbolData['filters']): DirectOrder {
  return {
    signal: { symbol, side: plan.side, entry: { type: 'limit', price: plan.entry.price }, stopPrice: plan.stopPrice, takeProfitPrice: plan.takeProfitPrice, takeProfitOrder: 'limit' },
    filters,
    quantity: plan.quantity,
    riskUsdt: plan.riskUsdt,
    marginUsdt: plan.marginUsdt,
    liquidationPrice: plan.liquidationPrice,
    validUntil: plan.entry.validUntil,
  };
}

/** Pone la orden límite del breakout en la vela siguiente a la decisión: se llena en el acto, queda pendiente o se cancela. */
function placeBreakoutOrder(ctx: Ctx, symbol: string, plan: BreakoutSignalPlan, capital: number, candle: Candle, filters: SymbolData['filters']): void {
  const { state, spec } = ctx;
  state.breakoutOrders.placed += 1;
  const result = openDirect(directOrderOf(plan, symbol, filters), candle, spec.costs);
  if (result.status === 'open') {
    state.breakoutOrders.filled += 1;
    state.open.set(symbol, { position: result.position, strategy: 'breakout', capitalAtOpen: capital, entryPrice: result.position.entryPrice, decidedAt: plan.decidedAt });
  } else if (result.status === 'pending') {
    state.pending.set(symbol, { order: result.order, capital, decidedAt: plan.decidedAt });
  } else {
    state.breakoutOrders.cancelledGap += 1;
  }
}

/** Cuenta una entrada que no se pudo abrir y la guarda para el modo papel. */
function dropEntry(state: RunState, entry: LiveEntry): void {
  state.entriesDropped += 1;
  state.droppedEntries.push({ symbol: entry.symbol, strategy: entry.plan.kind, decidedAt: entry.decidedAt });
}

function runScheduledEntries(ctx: Ctx): void {
  const { state } = ctx;
  const entries = state.entries.splice(0);
  for (const entry of entries) {
    const cursor = ctx.cursors.get(entry.symbol);
    const candle = cursor?.current;
    if (cursor === undefined || candle === undefined) {
      dropEntry(state, entry);
      continue;
    }
    const { plan } = entry;
    if (plan.kind === 'breakout') {
      // La orden se pone en la apertura que sigue al cierre de la señal; con un hueco de 1h esa vela no existe y no se pone.
      if (candle.openTime === plan.decidedAt) placeBreakoutOrder(ctx, entry.symbol, plan, entry.capital, candle, cursor.data.filters);
      else dropEntry(state, entry);
      continue;
    }
    const position = openEntry(ctx, plan, candle, cursor.data.filters);
    if (position === null) {
      dropEntry(state, entry);
      continue;
    }
    // Recién abierta, el promedio de la DCA es el llenado de la base; el Grid no tiene precio de entrada.
    const entryPrice = position.strategy === 'dca' ? position.averagePrice : null;
    state.open.set(entry.symbol, { position, strategy: plan.kind, capitalAtOpen: entry.capital, entryPrice, decidedAt: entry.decidedAt });
  }
}

/**
 * Avanza las órdenes límite puestas en una vela anterior (`placedAt < t`): se llenan (la posición pasa a abierta y esta misma vela la
 * evalúa `stepDirect`: el stop cuenta y el TP no), vencen o se cancelan (se cuentan y liberan el par), o siguen pendientes.
 */
function runPendingOrders(ctx: Ctx): void {
  const { state, spec } = ctx;
  for (const [symbol, pending] of [...state.pending]) {
    const candle = ctx.cursors.get(symbol)?.current;
    if (candle === undefined || pending.order.placedAt >= candle.openTime) continue;
    const result = stepDirectPending(pending.order, candle, spec.costs);
    if (result.status === 'pending') {
      state.pending.set(symbol, { ...pending, order: result.order });
      continue;
    }
    state.pending.delete(symbol);
    if (result.status === 'open') {
      state.breakoutOrders.filled += 1;
      state.open.set(symbol, { position: result.position, strategy: 'breakout', capitalAtOpen: pending.capital, entryPrice: result.position.entryPrice, decidedAt: pending.decidedAt });
    } else if (result.status === 'expired') {
      state.breakoutOrders.expired += 1;
    } else {
      state.breakoutOrders.cancelledGap += 1;
    }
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

/**
 * Aplica las filas con `fundingTime < T` que no se aplicaron, a la posición abierta que ya existía en ese momento. Una directa se
 * llena dentro de su vela (no a la apertura, salvo un gap): la fila de esa misma apertura no la alcanza.
 */
function runFunding(ctx: Ctx, cursor: Cursor, T: number): void {
  const rows = cursor.data.funding;
  for (;;) {
    const row = rows[cursor.fundingNext];
    if (row === undefined || row.fundingTime >= T) return;
    cursor.fundingNext += 1;
    const open = ctx.state.open.get(cursor.data.symbol);
    if (open === undefined) continue;
    const { position } = open;
    // La hora de la fila se redondea a la hora: una fila con milisegundos de más sigue siendo la de la apertura de la vela.
    const rowHour = Math.floor(row.fundingTime / H1) * H1;
    if (row.fundingTime < position.openedAt || (position.strategy === 'direct' && rowHour === position.openedAt)) continue;
    const markPrice = markPriceOf(cursor, row);
    ctx.state.open.set(cursor.data.symbol, { ...open, position: fundPosition(position, { rate: row.fundingRate, markPrice }) });
  }
}

// --- Avance de la vela ---

function stepOpenPosition(ctx: Ctx, cursor: Cursor, candle: Candle): void {
  const open = ctx.state.open.get(cursor.data.symbol);
  if (open === undefined) return;
  const result = stepPosition(open.position, candle, ctx.spec.costs);
  if ('closed' in result) recordClosed(ctx, result.closed, open);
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
function strategyApplies(strategy: BotStrategy, regime: RegimeReading['confirmed']): boolean {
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
  if (position.strategy === 'direct') return; // el breakout no tiene cierre por señal: sale por stop, take profit o fin de los datos
  if (position.strategy === 'dca') {
    if (shouldCloseDca(position.side, latest.reading, spec.configs.dca).close) state.closes.set(symbol, { reason: 'close_signal', decidedAt: T });
    return;
  }
  const last = cursor.closed4h - 1;
  const tailFrom = Math.max(cursor.data.starts4h[last] ?? 0, last - ctx.history + 1);
  const plan = { lowerPrice: at(position.levels, 0), upperPrice: at(position.levels, position.levels.length - 1) };
  const decision = shouldCloseGrid(plan, cursor.data.candles4h.slice(tailFrom, last + 1), spec.configs.grid);
  if (decision.close) state.closes.set(symbol, { reason: decision.code, decidedAt: T });
}

/** Evalúa una estrategia en un par en T: gate de régimen y huecos, ventanas cortadas en T, y `advise`. */
function evaluate(ctx: Ctx, cursor: Cursor, strategy: BotStrategy, T: number): void {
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
    skipGap(ctx, cursor, strategy, T);
    return;
  }
  const openBots = openBotsCount(ctx.state);
  // La pausa del Grid (`enabled: false`, TB-28) elige qué estrategia emite señales en vivo y con `--strategy all`.
  // Si el backtest llega acá con el Grid es porque se pidió explícitamente: se estudia aunque esté pausado.
  const configs = strategy === 'grid' ? { ...ctx.spec.configs, grid: { ...ctx.spec.configs.grid, enabled: true } } : ctx.spec.configs;
  const advice = advise({
    strategy,
    candles1h: data.candles1h.slice(w1.from, cursor.index + 1),
    candles4h: data.candles4h.slice(w4.from, cursor.closed4h),
    regime: latest.reading,
    dailyTrend: dailyTrendAtInstant(data, T),
    fundingRate: lastFundingRate(cursor),
    filters: data.filters,
    capital: signalCapital(ctx.state.account),
    riskState: riskStateOf(ctx.state.account, openBots, T),
    configs,
  });
  handleAdvice(ctx, cursor, advice, strategy, T);
}

/**
 * Evalúa el breakout en un par en T, solo en el cierre de una vela de su temporalidad (4h: `T % 4h === 0`; 1d: 00:00 UTC). No mira el
 * régimen de 4h: se evalúa con tendencia diaria alcista, bajista o sin datos (`ninguna` no tiene setup y no se cuenta). La ventana de la
 * temporalidad no puede cruzar un hueco y su última vela tiene que ser la del cierre T; si no, `skipped_gap`. `riskState.now` es T,
 * el cierre exacto de la vela, como exige `planBreakout`.
 */
function evaluateBreakout(ctx: Ctx, cursor: Cursor, T: number): void {
  const { data } = cursor;
  const config = ctx.spec.configs.breakout ?? defaultBreakoutConfig;
  const frame = INTERVAL_MS[config.timeframe];
  const dailyTrend = dailyTrendAtInstant(data, T);
  if (T % frame !== 0 || dailyTrend === 'ninguna') return;

  const closed = config.timeframe === '4h' ? cursor.closed4h : lastClosedDailyIndex(data.candles1d, T) + 1;
  const candles = config.timeframe === '4h' ? data.candles4h : data.candles1d;
  const starts = config.timeframe === '4h' ? data.starts4h : data.starts1d;
  const lastBar = candles[closed - 1];
  if (lastBar === undefined) return;
  const needed = Math.max(config.channelCandles, config.atrWarmupCandles) + 1;
  const window = windowStart(starts, closed - 1, Math.min(ctx.history, needed));
  if (lastBar.openTime + frame !== T || window.crossesGap) {
    skipGap(ctx, cursor, 'breakout', T);
    return;
  }
  const bars = candles.slice(window.from, closed);
  const advice = advise({
    strategy: 'breakout',
    candles4h: config.timeframe === '4h' ? bars : [],
    candles1d: config.timeframe === '1d' ? bars : [],
    dailyTrend,
    fundingRate: lastFundingRate(cursor),
    filters: data.filters,
    capital: signalCapital(ctx.state.account),
    riskState: riskStateOf(ctx.state.account, openBotsCount(ctx.state), T),
    // El archivo del breakout (`enabled: false`, TB-34) no frena el backtest: si llegó acá es porque se pidió `--strategy breakout`.
    configs: { grid: ctx.spec.configs.grid, breakout: { ...config, enabled: true }, risk: ctx.spec.configs.risk },
  });
  handleAdvice(ctx, cursor, advice, 'breakout', T);
}

/** Posiciones, entradas programadas y órdenes pendientes: lo que `risk/` cuenta como bots abiertos. */
function openBotsCount(state: RunState): number {
  return state.open.size + state.entries.length + state.pending.size;
}

/** Última tasa de funding liquidada hasta T. Atajo: sin fila liquidada en la ventana de carga, funding 0 (optimista), solo al inicio de la historia. */
function lastFundingRate(cursor: Cursor): number {
  return cursor.data.funding[cursor.rateIndex]?.fundingRate ?? 0;
}

/**
 * Vence las órdenes pendientes con `validUntil <= T`: en el cierre T la orden ya no vale y el par queda libre para decidir
 * (primero se vence y después se decide). Así `runPendingOrders` nunca las ve vencidas.
 */
function expirePendingAt(state: RunState, T: number): void {
  for (const [symbol, pending] of [...state.pending]) {
    if (pending.order.validUntil > T) continue;
    state.pending.delete(symbol);
    state.breakoutOrders.expired += 1;
  }
}

function runDecisions(ctx: Ctx, T: number): void {
  expirePendingAt(ctx.state, T);
  for (const symbol of ctx.spec.symbols) {
    const cursor = ctx.cursors.get(symbol);
    if (cursor === undefined || cursor.current === undefined) continue;
    scheduleCloseSignal(ctx, cursor, T);
    for (const strategy of ctx.spec.strategies) {
      const occupied = ctx.state.open.has(symbol) || ctx.state.pending.has(symbol) || ctx.state.entries.some((e) => e.symbol === symbol);
      if (ctx.state.account.status !== 'active' || occupied) break;
      if (strategy === 'trend' || strategy === 'grid1h') continue; // la tendencia y el grid de 1h (TB-43, TB-44) los corre el motor intradía
      if (strategy === 'breakout') evaluateBreakout(ctx, cursor, T);
      else evaluate(ctx, cursor, strategy, T);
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

/** Cierra lo que siga abierto al cierre de la última vela de cada par, a mercado (`end_of_data`). Las órdenes pendientes se descartan y cuentan como vencidas. */
function closeRemaining(ctx: Ctx): void {
  for (const [symbol, open] of [...ctx.state.open]) {
    const last = ctx.cursors.get(symbol)?.lastCandle;
    if (last === undefined) throw new Error(`Posición abierta de ${symbol} sin ninguna vela procesada.`);
    recordClosed(ctx, closeAtClose(open.position, last, 'end_of_data', ctx.spec.costs), open);
  }
  ctx.state.entriesDropped += ctx.state.entries.splice(0).length;
  ctx.state.breakoutOrders.expired += ctx.state.pending.size;
  ctx.state.pending.clear();
}

function newState(spec: RunSpec, rules: AccountRules): RunState {
  return {
    account: createAccount(spec.capitalMode, rules, spec.period.from),
    open: new Map(),
    closes: new Map(),
    entries: [],
    pending: new Map(),
    trades: [],
    signals: [],
    noSetups: {},
    equity: [],
    planStats: { gridsHistogram: {}, gridsAtMin: 0, dcaOrderCountHistogram: {}, dcaAtMin: 0 },
    entriesDropped: 0,
    droppedEntries: [],
    advice: [],
    breakoutOrders: { placed: 0, filled: 0, expired: 0, cancelledGap: 0 },
  };
}

/** Procesa la vela que empieza en `t`. Devuelve el motivo de fin si la corrida termina acá. */
function processCandle(ctx: Ctx, t: number): RunEndReason | null {
  const T = t + H1;
  for (const cursor of ctx.cursors.values()) advanceCursor(cursor, t);
  runScheduledCloses(ctx);
  runScheduledEntries(ctx);
  runPendingOrders(ctx);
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
  const { account, open, entries, pending } = ctx.state;
  return account.status === 'paused' && open.size === 0 && entries.length === 0 && pending.size === 0 ? 'paused' : null;
}

/** Lo que el modo papel necesita al terminar el período: lo abierto con su marca a mercado, lo programado y el estado del día. */
function liveStateOf(ctx: Ctx, lastT: number): LiveState {
  const { state, cursors } = ctx;
  const open: LiveOpen[] = [];
  for (const [symbol, entry] of state.open) {
    const lastClose = cursors.get(symbol)?.lastCandle?.close;
    if (lastClose === undefined) throw new Error(`Posición abierta de ${symbol} sin ninguna vela procesada.`);
    open.push({
      symbol,
      strategy: entry.strategy,
      position: entry.position,
      capitalAtOpen: entry.capitalAtOpen,
      entryPrice: entry.entryPrice,
      decidedAt: entry.decidedAt,
      lastClose,
      unrealizedUsdt: markToMarket(entry.position, lastClose),
    });
  }
  return {
    advice: state.advice,
    open,
    scheduledEntries: [...state.entries],
    scheduledCloses: [...state.closes].map(([symbol, { reason, decidedAt }]) => ({ symbol, reason, decidedAt })),
    droppedEntries: state.droppedEntries,
    todayResults: state.account.todayResults.filter((r) => Math.floor(Number(r.closedAt) / MS_PER_DAY) === Math.floor(lastT / MS_PER_DAY)),
    realizedCapital: state.account.realizedCapital,
  };
}

/**
 * Corre el backtest sobre `[period.from, period.to)` con los datos ya cargados. Recorre las velas de 1h; en cada una: cierres y aperturas
 * programados en su apertura, órdenes pendientes del breakout, funding, avance de las posiciones, patrimonio y decisiones en su cierre (que se ejecutan en la apertura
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
  if (spec.live?.keepOpenAtEnd !== true) closeRemaining(ctx);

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
      ...(spec.strategies.includes('breakout') ? { breakoutOrders: state.breakoutOrders } : {}),
    },
    ...(spec.live === undefined ? {} : { live: liveStateOf(ctx, spec.period.to) }),
  };
}
