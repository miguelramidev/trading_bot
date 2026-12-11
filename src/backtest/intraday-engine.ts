// Motor intradía del backtest de la tendencia de 1h (TB-43, parte 6; docs/design/TB-43-backtest-tendencia-btc.md, sección 6): avanza con un
// reloj regular de 5m, decide en cada cierre de 15m con la última vela de 1h cerrada (`advise`, estrategia `trend`) y ejecuta en la
// apertura de la primera vela de 5m siguiente con `direct-sim` (entrada a mercado, objetivo taker). Una operación a la vez, capital
// compuesto, funding, comisiones y deslizamiento incluidos, y los descartes contados por motivo.
// Sin mirar el futuro (regla 5): en T solo se pasan velas cerradas hasta T y la última tasa de funding liquidada hasta T. Determinista:
// sin reloj, azar ni red (los datos vienen cargados por `intraday-data.ts`). Montos en USDT; tiempos en ms UTC.
import type { HourlyRegimeConfig } from '../config/hourly-regime.js';
import type { RiskConfig } from '../config/risk.js';
import type { TrendPullbackConfig } from '../config/trend-pullback.js';
import { INTERVAL_MS, type Candle, type FundingRateRow } from '../exchange/types.js';
import type { ClosedTrade, EquityPoint, SignalEvent } from '../metrics/index.js';
import { lastClosedDailyIndex } from '../regime/daily-trend.js';
import { readHourlyTrend, type HourlyTrendReading } from '../regime/hourly.js';
import type { Side } from '../risk/position-size.js';
import { advise, type TrendSignalPlan } from '../signals/index.js';
import type { DailyTrendReading } from '../strategies/dca/types.js';
import { createAccount, recordClosedTrade, riskStateOf, signalCapital, type Account, type AccountRules } from './account.js';
import { applyDirectFunding, closeDirectAtClose, markDirectToMarket, openDirect, stepDirect } from './direct-sim.js';
import type { IntradayData } from './intraday-data.js';
import { atrPercentile, atrPercentSeries, buildTrendContext, type TrendContext } from './trend-context.js';
import type { Costs, DirectClosedPosition, DirectOrder, DirectPosition } from './types.js';

const M5 = INTERVAL_MS['5m'];
const M15 = INTERVAL_MS['15m'];
const H1 = INTERVAL_MS['1h'];

/** Qué correr: período `[from, to)` (`to` ya recortado a la última vela de 5m), configuración, costos y capital inicial. */
export interface TrendRunSpec {
  period: { from: number; to: number };
  /** `trend.stopMode` elige la variante (A o B). `makerFeeRate` es el de la comisión maker informativa del informe. */
  configs: { trend: TrendPullbackConfig; hourly: HourlyRegimeConfig; risk: RiskConfig; makerFeeRate: number };
  /** Costos de ejecución del simulador (en la corrida ×2 llegan multiplicados; los planes usan los de `configs.risk`). */
  costs: Costs;
  /** USDT al inicio; el capital es compuesto (sin escalera ni pausa). */
  initialCapital: number;
}

/** Operación cerrada de la tendencia de 1h: lo que pide `metrics/` más el detalle para el informe y su contexto. */
export interface TrendTrade extends ClosedTrade {
  strategy: 'trend';
  side: Side;
  /** Dirección de 1h de la señal (tipo de mercado de la planilla). */
  direction: 'alcista' | 'bajista';
  /** Cierre de la vela de 15m de la señal; `openedAt` es la apertura de la vela de 5m siguiente. */
  decidedAt: number;
  /** Precio de llenado de la entrada (con el deslizamiento). */
  entryPrice: number;
  /** Precio de salida (con el deslizamiento). */
  exitPrice: number;
  /** Cierre de la vela de 15m de la señal: el precio con el que se calcularon stop, objetivo y cantidad. */
  signalClose: number;
  stopPrice: number;
  takeProfitPrice: number;
  quantity: number;
  notional: number;
  leverage: number;
  /** Neto ÷ 1R. */
  rMultiple: number;
  /** Capital realizado después de cerrar la operación. */
  capitalAfterUsdt: number;
  context: TrendContext;
}

/** Huecos de datos que hicieron saltar una decisión (`skipped_gap`), por la serie que los tiene. */
export interface GapSkips {
  /** La ventana de velas de 15m cruza un hueco. */
  '15m': number;
  /** La ventana de velas de 1h cruza un hueco. */
  '1h': number;
  /** La última vela de 1h cerrada no es la del último cierre de hora. */
  '1h_stale': number;
}

/** Resultado de una corrida del motor intradía. */
export interface TrendRunResult {
  trades: TrendTrade[];
  /** Una por evaluación con setup (y los huecos saltados). */
  signals: SignalEvent[];
  /** Evaluaciones sin setup, por código (informativo, no son señales). */
  noSetups: Record<string, number>;
  /** Un punto por cierre de 15m: capital realizado más el resultado no realizado a precio de cierre de la vela de 5m. */
  equity: EquityPoint[];
  finalCapital: number;
  /** Primer cierre en que el capital realizado cayó el `stageDrawdownPause` desde el inicial (no se pausa). `null` si nunca. */
  stageDrawdownWouldPauseAt: number | null;
  gapSkips: GapSkips;
  dataNotes: {
    /** Entradas decididas cuya vela de 5m de apertura no existe, o que quedaron sin vela al terminar el período. */
    entriesDropped: number;
    /** Entradas canceladas porque la vela abrió en el stop o más allá (`gap_through_stop`). */
    entryCancelledGap: number;
    /** Velas de 5m que faltaron con la posición abierta (no se avanzó ese paso). */
    openTradeGaps5m: number;
    /** Filas de funding sin `markPrice` que usaron la apertura de la vela de 5m de esa hora. */
    fundingMarkFallbacks: number;
    /** Filas de funding sin `markPrice` y sin vela de 5m en su franja: se valuaron con el cierre de la última vela de 5m procesada. */
    fundingMarkFromLastCandle: number;
    /** Filas de funding sin precio alguno (ni marca, ni vela de la franja, ni vela anterior): no se cobraron. */
    fundingSkippedNoPrice: number;
  };
}

/** Entrada aprobada en `decidedAt` que se ejecuta en la apertura de 5m siguiente, con lo que sabía la decisión. */
interface ScheduledEntry {
  plan: TrendSignalPlan;
  capital: number;
  decidedAt: number;
  /** Índice de la vela de 15m de la señal en `data.candles15m`. */
  signalIndex15m: number;
  fundingRateAtDecision: number;
  dailyTrend: DailyTrendReading;
}

interface OpenTrade {
  position: DirectPosition;
  entry: ScheduledEntry;
}

/** Estado mutable de una corrida (solo adentro del motor). */
interface Run {
  data: IntradayData;
  spec: TrendRunSpec;
  rules: AccountRules;
  /** ATR % de cada vela de 15m, para el percentil del contexto. */
  atrPct: readonly number[];
  account: Account;
  open: OpenTrade | null;
  entry: ScheduledEntry | null;
  trades: TrendTrade[];
  signals: SignalEvent[];
  noSetups: Record<string, number>;
  equity: EquityPoint[];
  gapSkips: GapSkips;
  notes: TrendRunResult['dataNotes'];
  // Punteros sobre cada serie: nunca se mira más allá de T.
  /** Vela de 5m que abre en `t`, si existe, y el índice de la próxima por procesar. */
  current: Candle | undefined;
  next5m: number;
  lastCandle5m: Candle | undefined;
  /** Cantidad de velas de 15m y de 1h cerradas hasta T. */
  closed15m: number;
  closed1h: number;
  fundingNext: number;
  /** Índice de la última fila de funding con `fundingTime <= T` (-1 si no hay). */
  rateIndex: number;
  /** Lectura de 1h de la última vela cerrada (una por hora, se reusa en los cierres de 15m de esa hora). */
  hourly: { index: number; reading: HourlyTrendReading | { insufficient: true } } | null;
}

const floor5m = (ms: number): number => Math.floor(ms / M5) * M5;

/** Índice de la vela con ese `openTime` (búsqueda binaria; las velas están ordenadas), o -1. */
function indexOfOpen(candles: readonly Candle[], openTime: number): number {
  let lo = 0;
  let hi = candles.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const value = candles[mid]?.openTime ?? Infinity;
    if (value === openTime) return mid;
    if (value < openTime) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** Deja los punteros listos para la vela de 5m que empieza en `t`: la vela actual y lo cerrado hasta T = t + 5m. */
function advanceCursors(run: Run, t: number): void {
  const { candles5m, candles15m, candles1h, funding } = run.data;
  const T = t + M5;
  while ((candles5m[run.next5m]?.openTime ?? t) < t) run.next5m += 1;
  const candle = candles5m[run.next5m];
  run.current = candle?.openTime === t ? candle : undefined;
  if (run.current !== undefined) run.lastCandle5m = run.current;
  while ((candles15m[run.closed15m]?.openTime ?? Infinity) + M15 <= T) run.closed15m += 1;
  while ((candles1h[run.closed1h]?.openTime ?? Infinity) + H1 <= T) run.closed1h += 1;
  while ((funding[run.rateIndex + 1]?.fundingTime ?? Infinity) <= T) run.rateIndex += 1;
}

/** La orden de entrada a mercado con la cantidad, el 1R, el margen y la liquidación que ya calculó `risk/` (no se recalculan al llenar). */
function directOrderOf(plan: TrendSignalPlan, data: IntradayData): DirectOrder {
  return {
    signal: {
      symbol: data.symbol,
      side: plan.side,
      entry: { type: 'market' },
      stopPrice: plan.stopPrice,
      takeProfitPrice: plan.takeProfitPrice,
      takeProfitOrder: 'market',
    },
    filters: data.filters,
    quantity: plan.quantity,
    riskUsdt: plan.riskUsdt,
    marginUsdt: plan.marginUsdt,
    liquidationPrice: plan.liquidationPrice,
    validUntil: plan.decidedAt, // una entrada a mercado no vence: `openDirect` no lo usa
  };
}

/** Paso 1: ejecuta la entrada decidida en `t` con la vela de 5m que abre en `t`. Sin esa vela (hueco), se descarta y se cuenta. */
function runScheduledEntry(run: Run, t: number): void {
  const { entry } = run;
  if (entry === null) return;
  run.entry = null;
  if (run.current === undefined || entry.decidedAt !== t) {
    run.notes.entriesDropped += 1;
    return;
  }
  const result = openDirect(directOrderOf(entry.plan, run.data), run.current, run.spec.costs);
  if (result.status === 'cancelled') run.notes.entryCancelledGap += 1;
  else if (result.status === 'open') run.open = { position: result.position, entry };
  else throw new Error('Una entrada a mercado no puede quedar pendiente.');
}

/**
 * Precio de marca de una fila: el suyo; si falta, la apertura de la vela de 5m de esa franja (`fundingMarkFallbacks`); si tampoco hay
 * vela, el cierre de la última vela de 5m procesada (`fundingMarkFromLastCandle`). Sin ninguna, `null` (el llamador no cobra la fila).
 */
function markPriceOf(run: Run, row: FundingRateRow, slot: number): number | null {
  if (row.markPrice !== null) return row.markPrice;
  const slotCandle = run.data.candles5m[indexOfOpen(run.data.candles5m, slot)];
  if (slotCandle !== undefined) {
    run.notes.fundingMarkFallbacks += 1;
    return slotCandle.open;
  }
  if (run.lastCandle5m === undefined) return null;
  run.notes.fundingMarkFromLastCandle += 1;
  return run.lastCandle5m.close;
}

/**
 * Paso 2: aplica las filas de funding con `floor5m(fundingTime) <= t` a la posición abierta, solo si la franja es posterior a la
 * apertura de la posición. Una llenada en la apertura de las 08:00 no paga la fila de las 08:00 (abrió justo después de la liquidación);
 * una cerrada dentro de la vela de las 07:55 tampoco (ya no está abierta en el paso de las 08:00).
 */
function runFunding(run: Run, t: number): void {
  const rows = run.data.funding;
  for (;;) {
    const row = rows[run.fundingNext];
    if (row === undefined || floor5m(row.fundingTime) > t) return;
    run.fundingNext += 1;
    const { open } = run;
    const slot = floor5m(row.fundingTime);
    if (open === null || slot <= open.position.openedAt) continue;
    const markPrice = markPriceOf(run, row, slot);
    if (markPrice === null) {
      run.notes.fundingSkippedNoPrice += 1;
      continue;
    }
    run.open = { ...open, position: applyDirectFunding(open.position, { rate: row.fundingRate, markPrice }) };
  }
}

/** Registra la operación cerrada: actualiza la cuenta compuesta, arma el contexto y libera el lugar. */
function recordClosed(run: Run, open: OpenTrade, closed: DirectClosedPosition): void {
  const { entry } = open;
  const { plan } = entry;
  run.account = recordClosedTrade(run.account, closed, run.rules);
  const context = buildTrendContext({
    plan,
    closed,
    config: run.spec.configs.trend,
    filters: run.data.filters,
    dailyTrend: entry.dailyTrend,
    fundingRateAtDecision: entry.fundingRateAtDecision,
    atr15mPercentile: atrPercentile(run.atrPct, run.data.starts15m, entry.signalIndex15m, run.spec.configs.trend.atrPercentileDays),
  });
  run.trades.push({
    id: `${closed.symbol}-trend-${closed.openedAt}`,
    strategy: 'trend',
    symbol: closed.symbol,
    side: closed.side,
    direction: plan.direction,
    openedAt: closed.openedAt,
    closedAt: closed.closedAt,
    decidedAt: plan.decidedAt,
    capitalAtOpen: entry.capital,
    riskUsdt: closed.riskUsdt,
    grossPnlUsdt: closed.grossPnlUsdt,
    feesUsdt: closed.feesUsdt,
    fundingUsdt: closed.fundingUsdt,
    netPnlUsdt: closed.netPnlUsdt,
    exitReason: closed.exitReason,
    taken: true,
    entryPrice: open.position.entryPrice,
    exitPrice: closed.exitPrice,
    signalClose: plan.entry.referencePrice,
    stopPrice: plan.stopPrice,
    takeProfitPrice: plan.takeProfitPrice,
    quantity: plan.quantity,
    notional: plan.notional,
    leverage: plan.leverage,
    rMultiple: closed.rMultiple,
    capitalAfterUsdt: run.account.realizedCapital,
    context,
  });
  run.open = null;
}

/** Paso 3: avanza la posición abierta con la vela de 5m. Sin la vela, no avanza y se cuenta (la próxima aplica "abre más allá del stop"). */
function stepOpenPosition(run: Run): void {
  const { open, current } = run;
  if (open === null) return;
  if (current === undefined) {
    run.notes.openTradeGaps5m += 1;
    return;
  }
  const result = stepDirect(open.position, current, run.spec.costs);
  if ('closed' in result) recordClosed(run, open, result.closed);
  else run.open = { ...open, position: result.position };
}

/** Patrimonio al cierre de 15m: capital realizado más la marca a mercado a precio de cierre de la última vela de 5m. */
function pushEquity(run: Run, T: number): void {
  const mark = run.lastCandle5m?.close;
  const unrealized = run.open !== null && mark !== undefined ? markDirectToMarket(run.open.position, mark) : 0;
  run.equity.push({ t: T, equityUsdt: run.account.realizedCapital - run.account.depositsUsdt + unrealized });
}

/** Inicio de la ventana de `size` velas que termina en `end` y si cruza un hueco (el tramo contiguo de `end` empieza dentro de ella). */
function windowOf(starts: readonly number[], end: number, size: number): { from: number; crossesGap: boolean } {
  const from = Math.max(0, end - size + 1);
  return { from, crossesGap: (starts[end] ?? 0) > from };
}

/** Lectura de 1h de la vela cerrada `index`: una por hora (se reusa en los cierres de 15m siguientes de la misma hora). */
function hourlyReadingAt(run: Run, index: number): HourlyTrendReading | { insufficient: true } {
  if (run.hourly?.index !== index) {
    const size = run.spec.configs.hourly.windowCandles;
    const reading = readHourlyTrend(run.data.candles1h.slice(Math.max(0, index - size + 1), index + 1), run.spec.configs.hourly);
    run.hourly = { index, reading };
  }
  return run.hourly.reading;
}

/** Serie con hueco que impide decidir en T (la primera que aplique), o `null`. */
function gapSeriesAt(run: Run, T: number, index15m: number, index1h: number): keyof GapSkips | null {
  const { data, spec } = run;
  const last1h = data.candles1h[index1h];
  if (windowOf(data.starts15m, index15m, spec.configs.trend.entryWindowCandles).crossesGap) return '15m';
  if (last1h !== undefined && windowOf(data.starts1h, index1h, spec.configs.hourly.windowCandles).crossesGap) return '1h';
  if (last1h !== undefined && last1h.openTime + H1 !== Math.floor(T / H1) * H1) return '1h_stale';
  return null;
}

function count(record: Record<string, number>, code: string): void {
  record[code] = (record[code] ?? 0) + 1;
}

/**
 * Paso 4: decisión en el cierre de 15m `T`, si existe la vela de 15m que cierra en T. Orden: huecos (`skipped_gap`); lugar ocupado
 * (`advise` igual, y si devuelve algo distinto de "sin setup" se cuenta `risk:max_open_bots`); si no, `advise` y la entrada queda
 * programada para la apertura de 5m siguiente. Los rechazos se cuentan por código y los "sin setup" en `noSetups`.
 */
function decide(run: Run, T: number): void {
  const { data, spec, account } = run;
  const index15m = run.closed15m - 1;
  const index1h = run.closed1h - 1;
  const bar = data.candles15m[index15m];
  if (bar === undefined || bar.openTime + M15 !== T) return;
  const gap = gapSeriesAt(run, T, index15m, index1h);
  if (gap !== null) {
    run.gapSkips[gap] += 1;
    run.signals.push({ t: T, strategy: 'trend', symbol: data.symbol, outcome: 'skipped_gap' });
    return;
  }
  const hourly = index1h < 0 ? { insufficient: true as const } : hourlyReadingAt(run, index1h);
  if ('insufficient' in hourly) {
    count(run.noSetups, 'insufficient_candles');
    return;
  }
  const occupied = run.open !== null || run.entry !== null;
  const capital = signalCapital(account);
  const fundingRate = data.funding[run.rateIndex]?.fundingRate ?? 0; // atajo: sin fila liquidada (solo al inicio de la historia), funding 0
  const advice = advise({
    strategy: 'trend',
    candles15m: data.candles15m.slice(windowOf(data.starts15m, index15m, spec.configs.trend.entryWindowCandles).from, index15m + 1),
    hourly,
    fundingRate,
    filters: data.filters,
    capital,
    riskState: riskStateOf(account, occupied ? 1 : 0, T),
    configs: { trend: spec.configs.trend, risk: spec.configs.risk },
  });
  if (advice.kind === 'none') {
    count(run.noSetups, advice.code);
    return;
  }
  const event = { t: T, strategy: 'trend', symbol: data.symbol } as const;
  if (occupied) {
    run.signals.push({ ...event, outcome: 'risk_rejected', code: 'risk:max_open_bots' });
  } else if (advice.kind === 'signal') {
    run.signals.push({ ...event, outcome: 'taken' });
    const dailyTrend = data.dailyTrends[lastClosedDailyIndex(data.candles1d, T)] ?? 'sin_datos';
    run.entry = { plan: advice.plan, capital, decidedAt: T, signalIndex15m: index15m, fundingRateAtDecision: fundingRate, dailyTrend };
  } else {
    run.signals.push({ ...event, outcome: advice.kind, code: advice.code });
  }
}

/** Paso 5: al terminar el período cierra lo abierto al cierre de la última vela de 5m; una entrada programada sin vela se descarta. */
function closeRemaining(run: Run): void {
  const { open, lastCandle5m } = run;
  if (open !== null) {
    if (lastCandle5m === undefined) throw new Error('Posición abierta sin ninguna vela de 5m procesada.');
    recordClosed(run, open, closeDirectAtClose(open.position, lastCandle5m, 'end_of_data', run.spec.costs));
  }
  if (run.entry !== null) {
    run.notes.entriesDropped += 1;
    run.entry = null;
  }
}

/**
 * Corre el backtest de la tendencia de 1h sobre `[period.from, period.to)` con los datos ya cargados, con un reloj de 5m. En cada paso
 * `t` (T = t + 5m): entrada programada, funding, avance de la posición y, si T cierra una vela de 15m, patrimonio y decisión.
 */
export function runTrendBacktest(data: IntradayData, spec: TrendRunSpec): TrendRunResult {
  const rules: AccountRules = { fixedCapital: spec.initialCapital, ladderStages: [], stageDrawdownPause: spec.configs.risk.stageDrawdownPause };
  const run: Run = {
    data,
    spec,
    rules,
    atrPct: atrPercentSeries(data.candles15m, data.starts15m, spec.configs.trend.atrPeriod),
    account: createAccount('compound', rules, spec.period.from),
    open: null,
    entry: null,
    trades: [],
    signals: [],
    noSetups: {},
    equity: [],
    gapSkips: { '15m': 0, '1h': 0, '1h_stale': 0 },
    notes: { entriesDropped: 0, entryCancelledGap: 0, openTradeGaps5m: 0, fundingMarkFallbacks: 0, fundingMarkFromLastCandle: 0, fundingSkippedNoPrice: 0 },
    current: undefined,
    next5m: 0,
    lastCandle5m: undefined,
    closed15m: 0,
    closed1h: 0,
    fundingNext: 0,
    rateIndex: -1,
    hourly: null,
  };
  for (let t = Math.ceil(spec.period.from / M5) * M5; t < spec.period.to; t += M5) {
    advanceCursors(run, t);
    runScheduledEntry(run, t);
    runFunding(run, t);
    stepOpenPosition(run);
    if ((t + M5) % M15 === 0) {
      pushEquity(run, t + M5);
      decide(run, t + M5);
    }
  }
  closeRemaining(run);
  return {
    trades: run.trades,
    signals: run.signals,
    noSetups: run.noSetups,
    equity: run.equity,
    finalCapital: run.account.realizedCapital,
    stageDrawdownWouldPauseAt: run.account.stageDrawdownWouldPauseAt,
    gapSkips: run.gapSkips,
    dataNotes: run.notes,
  };
}
