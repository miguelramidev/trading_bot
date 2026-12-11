// Backtest del grid de 1h (TB-44, parte 8; docs/design/TB-44-backtest-grid-1h-btc.md, secciones 4 a 7): el grid como `IntradayStrategy`
// sobre el núcleo `intraday-core.ts`. Decide en cada cierre de 1h con `advise` (estrategia `grid1h`: pasa por `risk/`, regla 3), abre en
// la apertura de la vela de 5m siguiente, avanza con `grid-hourly-sim.ts` (salida por PnL: stop y take profit) y sale a mercado en la
// apertura de 5m siguiente si una vela de 15m cierra fuera del rango. Una posición a la vez, capital compuesto. El reloj, el lugar, la
// cuenta, el funding y los huecos son del núcleo.
// Sin mirar el futuro (regla 5): en T solo se pasan velas cerradas hasta T y la última tasa de funding liquidada hasta T. Determinista:
// sin reloj, azar ni red. Montos en USDT; tiempos en ms UTC.
import type { GridHourlyConfig } from '../config/grid-hourly.js';
import type { HourlyRegimeConfig } from '../config/hourly-regime.js';
import type { RiskConfig } from '../config/risk.js';
import { INTERVAL_MS } from '../exchange/types.js';
import type { ClosedTrade, EquityPoint, SignalEvent } from '../metrics/index.js';
import { advise, type GridHourlySignalPlan } from '../signals/index.js';
import type { DailyTrendReading } from '../strategies/dca/types.js';
import { buildGridHourlyContext, lastAtr, type GridHourlyContext } from './grid-hourly-context.js';
import {
  applyHourlyGridFunding,
  closeHourlyGridAtClose,
  closeHourlyGridAtOpen,
  markHourlyGrid,
  openHourlyGrid,
  stepHourlyGrid,
  type HourlyGridClosed,
  type HourlyGridPosition,
} from './grid-hourly-sim.js';
import {
  runIntradayBacktest,
  type DecisionView,
  type IntradayStrategy,
  type EntryDiscardEvent,
  type OpenTradeGapEvent,
  type StrategyDecision,
} from './intraday-core.js';
import type { IntradayData } from './intraday-data.js';
import type { Costs } from './types.js';

const H1 = INTERVAL_MS['1h'];

/** Qué correr: período `[from, to)` (`to` ya recortado a la última vela de 5m), configuración, costos y capital inicial. */
export interface GridHourlyRunSpec {
  period: { from: number; to: number };
  /** `gridHourly.rangeCandles` elige la variante (24 o 48). `risk` es el riesgo propio ya aplicado (`gridHourly.risk`). */
  configs: { gridHourly: GridHourlyConfig; hourly: HourlyRegimeConfig; risk: RiskConfig };
  /** Costos de ejecución del simulador (en la corrida ×2 llegan multiplicados; los planes usan los de `configs.risk`). */
  costs: Costs;
  /** USDT al inicio; el capital es compuesto (sin escalera ni pausa). */
  initialCapital: number;
}

/** Grid de 1h cerrado: lo que pide `metrics/` más el detalle para el informe y su contexto. */
export interface GridHourlyTrade extends ClosedTrade {
  strategy: 'grid1h';
  side: 'neutral';
  /** Cierre de la vela de 1h de la decisión; `openedAt` es la apertura de la vela de 5m siguiente. */
  decidedAt: number;
  gridCapitalUsdt: number;
  /** Precio de salida (con el deslizamiento). */
  exitPrice: number;
  /** Neto ÷ capital del grid. */
  resultPct: number;
  /** Neto ÷ 1R (1R = `stopLossPct` × capital del grid). */
  rMultiple: number;
  /** Capital realizado después de cerrar el grid. */
  capitalAfterUsdt: number;
  context: GridHourlyContext;
}

/** Huecos de datos que hicieron saltar una decisión (`skipped_gap`), por la serie que los tiene. */
export interface GridHourlyGapSkips {
  /** La ventana de velas de 1h cruza un hueco. */
  '1h': number;
  /** La última vela de 1h cerrada no existe o no es la del último cierre de hora. */
  '1h_stale': number;
}

/** Resultado de una corrida del grid de 1h (misma forma que `TrendRunResult`, con `trades` = los grids). */
export interface GridHourlyRunResult {
  trades: GridHourlyTrade[];
  /** Una por evaluación con setup (y los huecos saltados). */
  signals: SignalEvent[];
  /** Evaluaciones sin setup, por código (informativo, no son señales). */
  noSetups: Record<string, number>;
  /** Un punto por cierre de 15m: capital realizado más el resultado no realizado a precio de cierre de la vela de 5m. */
  equity: EquityPoint[];
  finalCapital: number;
  /** Primer cierre en que el capital realizado cayó el `stageDrawdownPause` desde el inicial (no se pausa). `null` si nunca. */
  stageDrawdownWouldPauseAt: number | null;
  gapSkips: GridHourlyGapSkips;
  /** Cada hueco con el grid abierto, con su instante (para el desglose por año de los descartes). */
  openTradeGapEvents?: OpenTradeGapEvent[];
  /** Cada entrada que no abrió, con su instante (la señal queda `taken`). */
  entryDiscardEvents?: EntryDiscardEvent[];
  dataNotes: {
    /** Entradas decididas cuya vela de 5m de apertura no existe, o que quedaron sin vela al terminar el período. */
    entriesDropped: number;
    /** Entradas canceladas porque la vela de 5m abrió en el piso o el techo, o más allá (`open_out_of_range`). */
    openOutOfRange: number;
    /** Velas de 5m que faltaron con el grid abierto (no se avanzó ese paso). */
    openTradeGaps5m: number;
    /** Cierres de 15m sin vela de 15m con el grid abierto (no se miró el fuera de rango). */
    openTradeGaps15m: number;
    /** Filas de funding sin `markPrice` que usaron la apertura de la vela de 5m de esa hora. */
    fundingMarkFallbacks: number;
    /** Filas de funding sin `markPrice` y sin vela de 5m en su franja: se valuaron con el cierre de la última vela de 5m procesada. */
    fundingMarkFromLastCandle: number;
    /** Filas de funding sin precio alguno: no se cobraron. */
    fundingSkippedNoPrice: number;
  };
}

/** Entrada aprobada en `decidedAt` que se ejecuta en la apertura de 5m siguiente, con lo que sabía la decisión. */
interface ScheduledEntry {
  plan: GridHourlySignalPlan;
  capital: number;
  decidedAt: number;
  fundingRateAtDecision: number;
  dailyTrend: DailyTrendReading;
  atr1h: number;
}

/** Inicio de la ventana de `size` velas que termina en `end` y si cruza un hueco (el tramo contiguo de `end` empieza dentro de ella). */
function windowOf(starts: readonly number[], end: number, size: number): { from: number; crossesGap: boolean } {
  const from = Math.max(0, end - size + 1);
  return { from, crossesGap: (starts[end] ?? 0) > from };
}

/**
 * Decisión en el cierre de 1h `T`. Orden: huecos (`skipped_gap`); lectura de 1h insuficiente; `advise`. El núcleo cuenta el lugar
 * ocupado como `risk:max_open_bots`.
 */
function decideGrid(view: DecisionView, spec: GridHourlyRunSpec): StrategyDecision<ScheduledEntry> {
  const { data, T, index1h, capital } = view;
  const { gridHourly, hourly: hourlyConfig, risk } = spec.configs;
  const last = data.candles1h[index1h];
  if (last === undefined || last.openTime + H1 !== T) return { kind: 'gap', series: '1h_stale' };
  const window = windowOf(data.starts1h, index1h, hourlyConfig.windowCandles);
  if (window.crossesGap) return { kind: 'gap', series: '1h' };
  const hourly = view.hourly();
  if ('insufficient' in hourly) return { kind: 'none', code: 'insufficient_candles' };
  const advice = advise({
    strategy: 'grid1h',
    candles1h: data.candles1h.slice(Math.max(0, index1h - gridHourly.rangeCandles + 1), index1h + 1),
    hourly,
    fundingRate: view.fundingRate,
    filters: data.filters,
    capital,
    riskState: view.riskState,
    configs: { gridHourly, risk },
  });
  if (advice.kind === 'none') return { kind: 'none', code: advice.code };
  if (advice.kind !== 'signal') return { kind: 'rejected', outcome: advice.kind, code: advice.code };
  return {
    kind: 'entry',
    entry: {
      plan: advice.plan,
      capital,
      decidedAt: T,
      fundingRateAtDecision: view.fundingRate,
      dailyTrend: view.dailyTrend(),
      atr1h: lastAtr(data.candles1h.slice(window.from, index1h + 1), gridHourly.atrPeriod),
    },
  };
}

/** El grid de 1h como estrategia del núcleo: libro de órdenes y salidas por PnL de `grid-hourly-sim.ts`. */
function gridHourlyStrategy(
  spec: GridHourlyRunSpec,
): IntradayStrategy<ScheduledEntry, HourlyGridPosition, HourlyGridClosed, GridHourlyTrade> {
  const { gridHourly } = spec.configs;
  return {
    name: 'grid1h',
    decisionInterval: '1h',
    initialGapSkips: { '1h': 0, '1h_stale': 0 },
    initialNotes: { openOutOfRange: 0, openTradeGaps15m: 0 },
    decide: (view) => decideGrid(view, spec),
    open: (entry, candle) => openHourlyGrid(entry.plan, candle),
    fund: applyHourlyGridFunding,
    step: stepHourlyGrid,
    // Solo el cierre de la vela de 15m cuenta: un máximo o mínimo fuera del rango, o un cierre igual al borde, no sacan al grid.
    exitOnClose15m: (position, candle15m) =>
      candle15m.close > position.upperPrice || candle15m.close < position.lowerPrice ? 'out_of_range' : null,
    closeAtOpen: closeHourlyGridAtOpen,
    closeAtClose: closeHourlyGridAtClose,
    mark: markHourlyGrid,
    toTrade(closed, entry, capitalAfterUsdt) {
      const { plan } = entry;
      return {
        id: `${closed.symbol}-grid1h-${closed.openedAt}`,
        strategy: 'grid1h',
        symbol: closed.symbol,
        side: 'neutral',
        openedAt: closed.openedAt,
        closedAt: closed.closedAt,
        decidedAt: entry.decidedAt,
        capitalAtOpen: entry.capital,
        riskUsdt: closed.riskUsdt,
        grossPnlUsdt: closed.grossPnlUsdt,
        feesUsdt: closed.feesUsdt,
        fundingUsdt: closed.fundingUsdt,
        netPnlUsdt: closed.netPnlUsdt,
        exitReason: closed.exitReason,
        taken: true,
        gridCapitalUsdt: plan.gridCapitalUsdt,
        exitPrice: closed.exitPrice,
        resultPct: closed.netPnlUsdt / plan.gridCapitalUsdt,
        rMultiple: closed.rMultiple,
        capitalAfterUsdt,
        context: buildGridHourlyContext({
          plan,
          closed,
          schedule: gridHourly.schedule,
          dailyTrend: entry.dailyTrend,
          fundingRateAtDecision: entry.fundingRateAtDecision,
          atr1h: entry.atr1h,
        }),
      };
    },
  };
}

/**
 * Corre el backtest del grid de 1h sobre `[period.from, period.to)` con los datos ya cargados: el núcleo intradía con el grid como
 * estrategia. Reapertura: un grid cerrado libera el lugar; la próxima decisión es el siguiente cierre de 1h con el lugar libre (si
 * cerró dentro de la última vela de 5m de la hora, ese mismo cierre ya puede reabrir).
 */
export function runGridHourlyBacktest(data: IntradayData, spec: GridHourlyRunSpec): GridHourlyRunResult {
  const run = runIntradayBacktest(
    data,
    {
      period: spec.period,
      hourly: spec.configs.hourly,
      costs: spec.costs,
      initialCapital: spec.initialCapital,
      stageDrawdownPause: spec.configs.risk.stageDrawdownPause,
    },
    gridHourlyStrategy(spec),
  );
  const { gapSkips, dataNotes } = run;
  return {
    trades: run.trades,
    signals: run.signals,
    noSetups: run.noSetups,
    equity: run.equity,
    finalCapital: run.finalCapital,
    stageDrawdownWouldPauseAt: run.stageDrawdownWouldPauseAt,
    gapSkips: { '1h': gapSkips['1h'] ?? 0, '1h_stale': gapSkips['1h_stale'] ?? 0 },
    openTradeGapEvents: run.openTradeGapEvents,
    entryDiscardEvents: run.entryDiscardEvents,
    dataNotes: {
      entriesDropped: dataNotes.entriesDropped ?? 0,
      openOutOfRange: dataNotes.openOutOfRange ?? 0,
      openTradeGaps5m: dataNotes.openTradeGaps5m ?? 0,
      openTradeGaps15m: dataNotes.openTradeGaps15m ?? 0,
      fundingMarkFallbacks: dataNotes.fundingMarkFallbacks ?? 0,
      fundingMarkFromLastCandle: dataNotes.fundingMarkFromLastCandle ?? 0,
      fundingSkippedNoPrice: dataNotes.fundingSkippedNoPrice ?? 0,
    },
  };
}
