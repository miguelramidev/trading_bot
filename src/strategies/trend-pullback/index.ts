// Tendencia de 1h con retroceso del RSI (TB-40/TB-43): entrada a mercado a favor de la tendencia de 1h, con stop a ATR o en el último swing.
export { planTrendPullback } from './plan.js';
export { lastConfirmedPivot, type Pivot } from './swing.js';
export type {
  TrendBar,
  TrendInput,
  TrendPlan,
  TrendRejectionCode,
  TrendResult,
  TrendStopMode,
} from './types.js';
