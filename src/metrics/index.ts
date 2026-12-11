// Punto de entrada de `metrics/`: métricas de operaciones cerradas y conteo de señales (TB-16; las reutiliza TB-15).
export { computeMetrics, groupMetrics, longestLosingStreak, maxDrawdown, profitFactorR, selectTrades } from './metrics.js';
export type { GroupBy, MetricsOptions, TradeSelection } from './metrics.js';
export { countSignals } from './signals.js';
export { assessSignificance, resultsInR } from './significance.js';
export type { Significance, SignificanceOptions } from './significance.js';
export type {
  ClosedTrade,
  EquityPoint,
  Metrics,
  MetricsStrategy,
  SignalCounts,
  SignalEvent,
  SignalOutcome,
  SignalSummary,
} from './types.js';
