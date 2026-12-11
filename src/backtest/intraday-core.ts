// Núcleo del motor intradía del backtest (TB-44, parte 3; docs/design/TB-44-backtest-grid-1h-btc.md, sección 4): avanza con un reloj
// regular de 5m y se ocupa de lo que no depende de la estrategia: punteros sin mirar el futuro, lugar único, cuenta compuesta, funding
// (antes de las salidas y entradas programadas), huecos, patrimonio cada 15m y fin de datos. La estrategia entra como dato
// (`IntradayStrategy`): decide, abre, avanza y cierra su posición; el núcleo la llama en el orden fijo de `runIntradayBacktest`.
// Sin mirar el futuro (regla 5): en T solo hay velas cerradas hasta T y la última tasa de funding liquidada hasta T. Determinista: sin
// reloj, azar ni red. Montos en USDT; tiempos en ms UTC.
import type { HourlyRegimeConfig } from '../config/hourly-regime.js';
import { INTERVAL_MS, type Candle, type FundingRateRow } from '../exchange/types.js';
import type { ClosedTrade, EquityPoint, MetricsStrategy, SignalEvent } from '../metrics/index.js';
import { lastClosedDailyIndex } from '../regime/daily-trend.js';
import { readHourlyTrend, type HourlyTrendReading } from '../regime/hourly.js';
import type { RiskState } from '../risk/rules.js';
import type { DailyTrendReading } from '../strategies/dca/types.js';
import { createAccount, recordClosedTrade, riskStateOf, signalCapital, type Account, type AccountRules } from './account.js';
import type { IntradayData } from './intraday-data.js';
import type { Costs, ExitReason, FundingCharge } from './types.js';

const M5 = INTERVAL_MS['5m'];
const M15 = INTERVAL_MS['15m'];
const H1 = INTERVAL_MS['1h'];

/** Qué correr: período `[from, to)` (`to` ya recortado a la última vela de 5m), lectura de 1h, costos y capital inicial. */
export interface IntradayRunSpec {
  period: { from: number; to: number };
  /** Configuración de la lectura de 1h cacheada por hora (`windowCandles` fija cuántas velas mira). */
  hourly: HourlyRegimeConfig;
  /** Costos de ejecución del simulador (en la corrida ×2 llegan multiplicados). */
  costs: Costs;
  /** USDT al inicio; el capital es compuesto (sin escalera ni pausa). */
  initialCapital: number;
  /** Caída del capital desde el inicial que habría pausado la cuenta (solo se anota, no se pausa). */
  stageDrawdownPause: number;
}

/** Lo que `decide` puede ver de T: solo cerrado hasta T. Las lecturas caras son funciones para no pagarlas si no se usan. */
export interface DecisionView {
  T: number;
  data: IntradayData;
  /** Índice de la última vela cerrada hasta T de cada serie (-1 si ninguna). */
  index15m: number;
  index1h: number;
  /** Lectura de la última vela de 1h cerrada (una por hora, cacheada). */
  hourly: () => HourlyTrendReading | { insufficient: true };
  /** `signalCapital(cuenta)`. */
  capital: number;
  /** `riskStateOf(cuenta, ocupado ? 1 : 0, T)`. */
  riskState: RiskState;
  /** Hay posición abierta, salida o entrada programada. */
  occupied: boolean;
  /** Última tasa liquidada hasta T (atajo: sin fila liquidada, solo al inicio de la historia, es 0). */
  fundingRate: number;
  /** Tendencia diaria de la última vela de 1d cerrada en T. */
  dailyTrend: () => DailyTrendReading;
}

/** Lo que decide la estrategia en un cierre. `skip` no cuenta nada (no hay vela de decisión en T). */
export type StrategyDecision<E> =
  | { kind: 'skip' }
  | { kind: 'gap'; series: string }
  | { kind: 'none'; code: string }
  | { kind: 'rejected'; outcome: 'strategy_rejected' | 'risk_rejected'; code: string }
  | { kind: 'entry'; entry: E };

/**
 * Una estrategia para el núcleo. `E` es la entrada decidida (con `decidedAt`), `P` la posición abierta, `C` la posición cerrada y `T`
 * la operación del informe. Las funciones son puras: el estado vive en `P`.
 */
export interface IntradayStrategy<E extends Entry, P, C extends Closed, T extends ClosedTrade> {
  name: Extract<MetricsStrategy, 'trend' | 'grid1h'>;
  /** Cada cuánto decide: en cada cierre de 15m o de 1h. */
  decisionInterval: '15m' | '1h';
  /** Claves (en 0) de los huecos que cuenta `decide` con `gap`. */
  initialGapSkips: Record<string, number>;
  /** Claves (en 0) de las notas de datos propias, además de las del núcleo. */
  initialNotes: Record<string, number>;
  decide(view: DecisionView): StrategyDecision<E>;
  /** Ejecuta la entrada con la vela de 5m que abre en `decidedAt`. Si se cancela, `note` es la clave de `initialNotes` que se cuenta. */
  open(entry: E, candle5m: Candle, costs: Costs): { status: 'open'; position: P } | { status: 'cancelled'; note: string };
  fund(position: P, charge: FundingCharge): P;
  step(position: P, candle5m: Candle, costs: Costs): { position: P } | { closed: C };
  /** Al cierre de 15m, con la vela de 15m real: motivo de salida a mercado en la apertura de 5m siguiente, o `null`. Opcional. */
  exitOnClose15m?(position: P, candle15m: Candle): ExitReason | null;
  closeAtOpen(position: P, candle5m: Candle, reason: ExitReason, costs: Costs): C;
  closeAtClose(position: P, candle5m: Candle, reason: ExitReason, costs: Costs): C;
  /** Resultado no realizado a `price` (para el patrimonio). */
  mark(position: P, price: number): number;
  /** Arma la operación del informe (después de registrar el cierre en la cuenta). */
  toTrade(closed: C, entry: E, capitalAfterUsdt: number): T;
}

/** Resultado de una corrida del núcleo. */
export interface IntradayRunResult<T> {
  trades: T[];
  /** Una por evaluación con setup (y los huecos saltados). */
  signals: SignalEvent[];
  /** Evaluaciones sin setup, por código (informativo, no son señales). */
  noSetups: Record<string, number>;
  /** Un punto por cierre de 15m: capital realizado más el resultado no realizado a precio de cierre de la vela de 5m. */
  equity: EquityPoint[];
  finalCapital: number;
  /** Primer cierre en que el capital realizado cayó el `stageDrawdownPause` desde el inicial (no se pausa). `null` si nunca. */
  stageDrawdownWouldPauseAt: number | null;
  /** Decisiones saltadas por hueco, por serie (las claves de `initialGapSkips`). */
  gapSkips: Record<string, number>;
  /** Notas de datos: las del núcleo (`entriesDropped`, `openTradeGaps5m`, `fundingMark*`, `fundingSkippedNoPrice`) y las de la estrategia. */
  dataNotes: Record<string, number>;
  /** Cada hueco de datos con una posición abierta (`open_trade_gaps_5m`, `open_trade_gaps_15m`) con su instante, para el desglose por año. */
  openTradeGapEvents: OpenTradeGapEvent[];
  /** Cada entrada decidida que no llegó a abrir (`open_out_of_range`, `entry_cancelled_gap`, `entries_dropped`) con el instante donde pasó; la señal sigue `taken`. */
  entryDiscardEvents: EntryDiscardEvent[];
}

/** Una entrada decidida que no abrió: instante (ms UTC) y código del informe. */
export interface EntryDiscardEvent {
  t: number;
  code: string;
}

/** Un hueco de datos con una posición abierta: instante (ms UTC) y código del informe. */
export interface OpenTradeGapEvent {
  t: number;
  code: 'open_trade_gaps_5m' | 'open_trade_gaps_15m';
}

/** Lo mínimo que el núcleo lee de una entrada decidida y de una posición cerrada. */
interface Entry {
  decidedAt: number;
}
interface Closed {
  netPnlUsdt: number;
  closedAt: number;
}

/** Posición abierta con la entrada que la originó. */
interface OpenTrade<E, P> {
  position: P;
  entry: E;
}

/** Estado mutable de una corrida (solo adentro del núcleo). */
interface Run<E extends Entry, P, C extends Closed, T extends ClosedTrade> {
  data: IntradayData;
  spec: IntradayRunSpec;
  strategy: IntradayStrategy<E, P, C, T>;
  rules: AccountRules;
  account: Account;
  open: OpenTrade<E, P> | null;
  /** Entrada decidida en T, a ejecutar en la apertura de 5m siguiente. */
  entry: E | null;
  entryDiscardEvents: EntryDiscardEvent[];
  openTradeGapEvents: OpenTradeGapEvent[];
  /** Salida a mercado programada para la próxima vela de 5m que exista. */
  exit: ExitReason | null;
  trades: T[];
  signals: SignalEvent[];
  noSetups: Record<string, number>;
  equity: EquityPoint[];
  gapSkips: Record<string, number>;
  notes: Record<string, number>;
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
  /** Lectura de 1h de la última vela cerrada (una por hora, se reusa en los cierres siguientes de esa hora). */
  hourly: { index: number; reading: HourlyTrendReading | { insufficient: true } } | null;
}

const floor5m = (ms: number): number => Math.floor(ms / M5) * M5;

function bump(record: Record<string, number>, code: string): void {
  record[code] = (record[code] ?? 0) + 1;
}

/** Clave de nota (`openOutOfRange`) a código del informe (`open_out_of_range`). */
const noteCode = (note: string): string => note.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** La entrada programada no llegó a abrir: se anota el evento con su instante. La señal de la decisión sigue `taken` (no mira el futuro). */
function discardEntry<E extends Entry, P, C extends Closed, T extends ClosedTrade>(run: Run<E, P, C, T>, note: string, t: number): void {
  run.entryDiscardEvents.push({ t, code: noteCode(note) });
}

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
function advanceCursors<E extends Entry, P, C extends Closed, T extends ClosedTrade>(
  run: Run<E, P, C, T>,
  t: number,
): void {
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

/**
 * Precio de marca de una fila: el suyo; si falta, la apertura de la vela de 5m de esa franja (`fundingMarkFallbacks`); si tampoco hay
 * vela, el cierre de la última vela de 5m procesada (`fundingMarkFromLastCandle`). Sin ninguna, `null` (el llamador no cobra la fila).
 */
function markPriceOf<E extends Entry, P, C extends Closed, T extends ClosedTrade>(
  run: Run<E, P, C, T>,
  row: FundingRateRow,
  slot: number,
): number | null {
  if (row.markPrice !== null) return row.markPrice;
  const slotCandle = run.data.candles5m[indexOfOpen(run.data.candles5m, slot)];
  if (slotCandle !== undefined) {
    bump(run.notes, 'fundingMarkFallbacks');
    return slotCandle.open;
  }
  if (run.lastCandle5m === undefined) return null;
  bump(run.notes, 'fundingMarkFromLastCandle');
  return run.lastCandle5m.close;
}

/**
 * Aplica las filas de funding con `floor5m(fundingTime) <= t` a la posición abierta, solo si la franja es posterior a su apertura
 * (`openedAt`, que la estrategia declara en la posición). Corre antes de las salidas y entradas programadas del mismo paso: una
 * posición que se cierra en la apertura de las 08:00 paga la fila de las 08:00 (estaba abierta en la liquidación), y una que se abre
 * en esa apertura no la paga.
 */
function runFunding<E extends Entry, P extends { openedAt: number }, C extends Closed, T extends ClosedTrade>(
  run: Run<E, P, C, T>,
  t: number,
): void {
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
      bump(run.notes, 'fundingSkippedNoPrice');
      continue;
    }
    run.open = { ...open, position: run.strategy.fund(open.position, { rate: row.fundingRate, markPrice }) };
  }
}

/** Registra la operación cerrada: actualiza la cuenta compuesta, arma la operación del informe y libera el lugar. */
function recordClosed<E extends Entry, P, C extends Closed, T extends ClosedTrade>(
  run: Run<E, P, C, T>,
  open: OpenTrade<E, P>,
  closed: C,
): void {
  run.account = recordClosedTrade(run.account, closed, run.rules);
  run.trades.push(run.strategy.toTrade(closed, open.entry, run.account.realizedCapital));
  run.open = null;
}

/** Salida programada: cierra a mercado en la apertura de la vela de 5m de `t`. Sin vela, queda pendiente para la próxima que exista. */
function runScheduledExit<E extends Entry, P, C extends Closed, T extends ClosedTrade>(
  run: Run<E, P, C, T>,
): void {
  const { open, exit, current } = run;
  if (exit === null || current === undefined) return;
  run.exit = null;
  if (open !== null) recordClosed(run, open, run.strategy.closeAtOpen(open.position, current, exit, run.spec.costs));
}

/** Entrada programada: se ejecuta con la vela de 5m que abre en `t`. Sin esa vela (hueco), se descarta y se cuenta. */
function runScheduledEntry<E extends Entry, P, C extends Closed, T extends ClosedTrade>(
  run: Run<E, P, C, T>,
  t: number,
): void {
  const { entry } = run;
  if (entry === null) return;
  run.entry = null;
  if (run.current === undefined || entry.decidedAt !== t) {
    bump(run.notes, 'entriesDropped');
    discardEntry(run, 'entriesDropped', t);
    return;
  }
  const result = run.strategy.open(entry, run.current, run.spec.costs);
  if (result.status === 'cancelled') {
    bump(run.notes, result.note);
    discardEntry(run, result.note, t);
  } else {
    run.open = { position: result.position, entry };
  }
}

/** Avanza la posición abierta con la vela de 5m. Sin la vela, no avanza y se cuenta (la próxima aplica "abre más allá del stop"). */
function stepOpenPosition<E extends Entry, P, C extends Closed, T extends ClosedTrade>(
  run: Run<E, P, C, T>,
  t: number,
): void {
  const { open, current } = run;
  if (open === null) return;
  if (current === undefined) {
    bump(run.notes, 'openTradeGaps5m');
    run.openTradeGapEvents.push({ t, code: 'open_trade_gaps_5m' });
    return;
  }
  const result = run.strategy.step(open.position, current, run.spec.costs);
  if ('closed' in result) recordClosed(run, open, result.closed);
  else run.open = { ...open, position: result.position };
}

/** Patrimonio al cierre de 15m: capital realizado más la marca a mercado a precio de cierre de la última vela de 5m. */
function pushEquity<E extends Entry, P, C extends Closed, T extends ClosedTrade>(
  run: Run<E, P, C, T>,
  T: number,
): void {
  const mark = run.lastCandle5m?.close;
  const unrealized = run.open !== null && mark !== undefined ? run.strategy.mark(run.open.position, mark) : 0;
  run.equity.push({ t: T, equityUsdt: run.account.realizedCapital - run.account.depositsUsdt + unrealized });
}

/** Lectura de 1h de la vela cerrada `index`: una por hora (se reusa en los cierres siguientes de la misma hora). */
function hourlyReadingAt<E extends Entry, P, C extends Closed, T extends ClosedTrade>(
  run: Run<E, P, C, T>,
  index: number,
): HourlyTrendReading | { insufficient: true } {
  if (index < 0) return { insufficient: true };
  if (run.hourly?.index !== index) {
    const size = run.spec.hourly.windowCandles;
    const reading = readHourlyTrend(run.data.candles1h.slice(Math.max(0, index - size + 1), index + 1), run.spec.hourly);
    run.hourly = { index, reading };
  }
  return run.hourly.reading;
}

/**
 * Decisión en el cierre `T` (de la serie de `decisionInterval`). Los huecos y los "sin setup" se cuentan siempre; con el lugar ocupado
 * (posición, salida o entrada programada), una entrada o un rechazo se cuenta `risk:max_open_bots`; si no, la entrada queda
 * programada para la apertura de 5m siguiente y los rechazos se cuentan por código.
 */
function decideAt<E extends Entry, P, C extends Closed, T extends ClosedTrade>(
  run: Run<E, P, C, T>,
  T: number,
): void {
  const { data, account, strategy } = run;
  const index15m = run.closed15m - 1;
  const index1h = run.closed1h - 1;
  const occupied = run.open !== null || run.entry !== null || run.exit !== null;
  const capital = signalCapital(account);
  const fundingRate = data.funding[run.rateIndex]?.fundingRate ?? 0;
  const decision = strategy.decide({
    T,
    data,
    index15m,
    index1h,
    hourly: () => hourlyReadingAt(run, index1h),
    capital,
    riskState: riskStateOf(account, occupied ? 1 : 0, T),
    occupied,
    fundingRate,
    dailyTrend: () => data.dailyTrends[lastClosedDailyIndex(data.candles1d, T)] ?? 'sin_datos',
  });
  if (decision.kind === 'skip') return;
  const event = { t: T, strategy: strategy.name, symbol: data.symbol } as const;
  if (decision.kind === 'gap') {
    bump(run.gapSkips, decision.series);
    run.signals.push({ ...event, outcome: 'skipped_gap' });
  } else if (decision.kind === 'none') {
    bump(run.noSetups, decision.code);
  } else if (occupied) {
    run.signals.push({ ...event, outcome: 'risk_rejected', code: 'risk:max_open_bots' });
  } else if (decision.kind === 'entry') {
    run.signals.push({ ...event, outcome: 'taken' });
    run.entry = decision.entry;
  } else {
    run.signals.push({ ...event, outcome: decision.outcome, code: decision.code });
  }
}

/** Cierre de 15m `T`: patrimonio, salida fuera de rango si la estrategia la tiene y, si `T` cierra su intervalo, la decisión. */
function runClose15m<E extends Entry, P, C extends Closed, T extends ClosedTrade>(
  run: Run<E, P, C, T>,
  T: number,
): void {
  pushEquity(run, T);
  const { open, strategy } = run;
  if (open !== null && run.exit === null && strategy.exitOnClose15m !== undefined) {
    const bar = run.data.candles15m[run.closed15m - 1];
    if (bar === undefined || bar.openTime + M15 !== T) {
      bump(run.notes, 'openTradeGaps15m');
      run.openTradeGapEvents.push({ t: T, code: 'open_trade_gaps_15m' });
    } else run.exit = strategy.exitOnClose15m(open.position, bar);
  }
  if (T % (strategy.decisionInterval === '15m' ? M15 : H1) === 0) decideAt(run, T);
}

/** Al terminar el período cierra lo abierto al cierre de la última vela de 5m; una entrada programada sin vela se descarta. */
function closeRemaining<E extends Entry, P, C extends Closed, T extends ClosedTrade>(
  run: Run<E, P, C, T>,
): void {
  const { open, lastCandle5m } = run;
  if (open !== null) {
    if (lastCandle5m === undefined) throw new Error('Posición abierta sin ninguna vela de 5m procesada.');
    recordClosed(run, open, run.strategy.closeAtClose(open.position, lastCandle5m, 'end_of_data', run.spec.costs));
  }
  if (run.entry !== null) {
    bump(run.notes, 'entriesDropped');
    discardEntry(run, 'entriesDropped', run.spec.period.to);
    run.entry = null;
  }
}

/**
 * Corre una estrategia sobre `[period.from, period.to)` con los datos ya cargados, con un reloj de 5m. En cada paso `t` (T = t + 5m):
 * punteros, funding, salida programada, entrada programada, avance de la posición y, si T cierra una vela de 15m, patrimonio, salida
 * fuera de rango y decisión.
 */
export function runIntradayBacktest<
  E extends { decidedAt: number },
  P extends { openedAt: number },
  C extends { netPnlUsdt: number; closedAt: number },
  T extends ClosedTrade,
>(data: IntradayData, spec: IntradayRunSpec, strategy: IntradayStrategy<E, P, C, T>): IntradayRunResult<T> {
  const rules: AccountRules = { fixedCapital: spec.initialCapital, ladderStages: [], stageDrawdownPause: spec.stageDrawdownPause };
  const run: Run<E, P, C, T> = {
    data,
    spec,
    strategy,
    rules,
    account: createAccount('compound', rules, spec.period.from),
    open: null,
    entry: null,
    entryDiscardEvents: [],
    openTradeGapEvents: [],
    exit: null,
    trades: [],
    signals: [],
    noSetups: {},
    equity: [],
    gapSkips: { ...strategy.initialGapSkips },
    notes: {
      entriesDropped: 0,
      ...strategy.initialNotes,
      openTradeGaps5m: 0,
      fundingMarkFallbacks: 0,
      fundingMarkFromLastCandle: 0,
      fundingSkippedNoPrice: 0,
    },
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
    runFunding(run, t);
    runScheduledExit(run);
    runScheduledEntry(run, t);
    stepOpenPosition(run, t);
    if ((t + M5) % M15 === 0) runClose15m(run, t + M5);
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
    openTradeGapEvents: run.openTradeGapEvents,
    entryDiscardEvents: run.entryDiscardEvents,
  };
}
