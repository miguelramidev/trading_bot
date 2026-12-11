// Motor intradía del backtest de la tendencia de 1h (TB-43, parte 6; docs/design/TB-43-backtest-tendencia-btc.md, sección 6): la tendencia
// como `IntradayStrategy` sobre el núcleo `intraday-core.ts` (TB-44). Decide en cada cierre de 15m con la última vela de 1h cerrada
// (`advise`, estrategia `trend`) y ejecuta en la apertura de la primera vela de 5m siguiente con `direct-sim` (entrada a mercado,
// objetivo taker). Una operación a la vez, capital compuesto, funding, comisiones y deslizamiento incluidos, y los descartes contados
// por motivo. El reloj, el lugar, la cuenta, el funding y los huecos son del núcleo.
// Sin mirar el futuro (regla 5): en T solo se pasan velas cerradas hasta T y la última tasa de funding liquidada hasta T. Determinista:
// sin reloj, azar ni red (los datos vienen cargados por `intraday-data.ts`). Montos en USDT; tiempos en ms UTC.
import type { HourlyRegimeConfig } from '../config/hourly-regime.js';
import type { RiskConfig } from '../config/risk.js';
import type { TrendPullbackConfig } from '../config/trend-pullback.js';
import { INTERVAL_MS } from '../exchange/types.js';
import type { ClosedTrade, EquityPoint, SignalEvent } from '../metrics/index.js';
import type { Side } from '../risk/position-size.js';
import { advise, type TrendSignalPlan } from '../signals/index.js';
import type { DailyTrendReading } from '../strategies/dca/types.js';
import { applyDirectFunding, closeDirectAtClose, closeDirectAtOpen, markDirectToMarket, openDirect, stepDirect } from './direct-sim.js';
import { runIntradayBacktest, type DecisionView, type IntradayStrategy, type StrategyDecision } from './intraday-core.js';
import type { IntradayData } from './intraday-data.js';
import { atrPercentile, atrPercentSeries, buildTrendContext, type TrendContext } from './trend-context.js';
import type { Costs, DirectClosedPosition, DirectOrder, DirectPosition } from './types.js';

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

/** Posición cerrada de la tendencia con el precio de llenado de la entrada (la posición ya no existe al armar la operación). */
type TrendClosed = DirectClosedPosition & { entryPrice: number };

const withEntryPrice = (position: DirectPosition, closed: DirectClosedPosition): TrendClosed => ({ ...closed, entryPrice: position.entryPrice });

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

/** Inicio de la ventana de `size` velas que termina en `end` y si cruza un hueco (el tramo contiguo de `end` empieza dentro de ella). */
function windowOf(starts: readonly number[], end: number, size: number): { from: number; crossesGap: boolean } {
  const from = Math.max(0, end - size + 1);
  return { from, crossesGap: (starts[end] ?? 0) > from };
}

/** Serie con hueco que impide decidir en T (la primera que aplique), o `null`. */
function gapSeriesAt(view: DecisionView, config: TrendPullbackConfig, hourly: HourlyRegimeConfig): keyof GapSkips | null {
  const { data, T, index15m, index1h } = view;
  const last1h = data.candles1h[index1h];
  if (windowOf(data.starts15m, index15m, config.entryWindowCandles).crossesGap) return '15m';
  if (last1h !== undefined && windowOf(data.starts1h, index1h, hourly.windowCandles).crossesGap) return '1h';
  if (last1h !== undefined && last1h.openTime + H1 !== Math.floor(T / H1) * H1) return '1h_stale';
  return null;
}

/**
 * Decisión en el cierre de 15m `T`. Orden: huecos (`skipped_gap`); lectura de 1h insuficiente; `advise`. Si no hay vela de 15m que
 * cierre en T, no se decide (`skip`). El núcleo cuenta el lugar ocupado como `risk:max_open_bots`.
 */
function decideTrend(view: DecisionView, spec: TrendRunSpec): StrategyDecision<ScheduledEntry> {
  const { data, T, index15m, capital } = view;
  const bar = data.candles15m[index15m];
  if (bar === undefined || bar.openTime + M15 !== T) return { kind: 'skip' };
  const { trend, hourly: hourlyConfig, risk } = spec.configs;
  const gap = gapSeriesAt(view, trend, hourlyConfig);
  if (gap !== null) return { kind: 'gap', series: gap };
  const hourly = view.hourly();
  if ('insufficient' in hourly) return { kind: 'none', code: 'insufficient_candles' };
  const advice = advise({
    strategy: 'trend',
    candles15m: data.candles15m.slice(windowOf(data.starts15m, index15m, trend.entryWindowCandles).from, index15m + 1),
    hourly,
    fundingRate: view.fundingRate,
    filters: data.filters,
    capital,
    riskState: view.riskState,
    configs: { trend, risk },
  });
  if (advice.kind === 'none') return { kind: 'none', code: advice.code };
  if (advice.kind !== 'signal') return { kind: 'rejected', outcome: advice.kind, code: advice.code };
  return {
    kind: 'entry',
    entry: {
      plan: advice.plan,
      capital,
      decidedAt: T,
      signalIndex15m: index15m,
      fundingRateAtDecision: view.fundingRate,
      dailyTrend: view.dailyTrend(),
    },
  };
}

/** La tendencia de 1h como estrategia del núcleo: entrada a mercado y salidas de `direct-sim`. */
function trendStrategy(
  spec: TrendRunSpec,
  atrPct: readonly number[],
  data: IntradayData,
): IntradayStrategy<ScheduledEntry, DirectPosition, TrendClosed, TrendTrade> {
  const { trend } = spec.configs;
  return {
    name: 'trend',
    decisionInterval: '15m',
    initialGapSkips: { '15m': 0, '1h': 0, '1h_stale': 0 },
    initialNotes: { entryCancelledGap: 0 },
    decide: (view) => decideTrend(view, spec),
    open(entry, candle, costs) {
      const result = openDirect(directOrderOf(entry.plan, data), candle, costs);
      if (result.status === 'cancelled') return { status: 'cancelled', note: 'entryCancelledGap' };
      if (result.status === 'open') return { status: 'open', position: result.position };
      throw new Error('Una entrada a mercado no puede quedar pendiente.');
    },
    fund: applyDirectFunding,
    step(position, candle, costs) {
      const result = stepDirect(position, candle, costs);
      return 'closed' in result ? { closed: withEntryPrice(position, result.closed) } : result;
    },
    closeAtOpen: (position, candle, reason, costs) => withEntryPrice(position, closeDirectAtOpen(position, candle, reason, costs)),
    closeAtClose: (position, candle, reason, costs) => withEntryPrice(position, closeDirectAtClose(position, candle, reason, costs)),
    mark: markDirectToMarket,
    toTrade(closed, entry, capitalAfterUsdt) {
      const { plan } = entry;
      const context = buildTrendContext({
        plan,
        closed,
        config: trend,
        filters: data.filters,
        dailyTrend: entry.dailyTrend,
        fundingRateAtDecision: entry.fundingRateAtDecision,
        atr15mPercentile: atrPercentile(atrPct, data.starts15m, entry.signalIndex15m, trend.atrPercentileDays),
      });
      return {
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
        entryPrice: closed.entryPrice,
        exitPrice: closed.exitPrice,
        signalClose: plan.entry.referencePrice,
        stopPrice: plan.stopPrice,
        takeProfitPrice: plan.takeProfitPrice,
        quantity: plan.quantity,
        notional: plan.notional,
        leverage: plan.leverage,
        rMultiple: closed.rMultiple,
        capitalAfterUsdt,
        context,
      };
    },
  };
}

/**
 * Corre el backtest de la tendencia de 1h sobre `[period.from, period.to)` con los datos ya cargados: el núcleo intradía con la
 * tendencia como estrategia. El resultado tiene la forma de siempre (`gapSkips` y `dataNotes` con sus claves fijas).
 */
export function runTrendBacktest(data: IntradayData, spec: TrendRunSpec): TrendRunResult {
  const atrPct = atrPercentSeries(data.candles15m, data.starts15m, spec.configs.trend.atrPeriod);
  const run = runIntradayBacktest(
    data,
    {
      period: spec.period,
      hourly: spec.configs.hourly,
      costs: spec.costs,
      initialCapital: spec.initialCapital,
      stageDrawdownPause: spec.configs.risk.stageDrawdownPause,
    },
    trendStrategy(spec, atrPct, data),
  );
  const { gapSkips, dataNotes } = run;
  return {
    trades: run.trades,
    signals: run.signals,
    noSetups: run.noSetups,
    equity: run.equity,
    finalCapital: run.finalCapital,
    stageDrawdownWouldPauseAt: run.stageDrawdownWouldPauseAt,
    gapSkips: { '15m': gapSkips['15m'] ?? 0, '1h': gapSkips['1h'] ?? 0, '1h_stale': gapSkips['1h_stale'] ?? 0 },
    dataNotes: {
      entriesDropped: dataNotes.entriesDropped ?? 0,
      entryCancelledGap: dataNotes.entryCancelledGap ?? 0,
      openTradeGaps5m: dataNotes.openTradeGaps5m ?? 0,
      fundingMarkFallbacks: dataNotes.fundingMarkFallbacks ?? 0,
      fundingMarkFromLastCandle: dataNotes.fundingMarkFromLastCandle ?? 0,
      fundingSkippedNoPrice: dataNotes.fundingSkippedNoPrice ?? 0,
    },
  };
}
