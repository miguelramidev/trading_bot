// Reglas de riesgo: tamaño de posición y apalancamiento según el stop (TB-11), reglas de rechazo y límites diarios (TB-12).
export {
  calculatePositionSize,
  type PositionSizeInput,
  type PositionSizeRejection,
  type PositionSizeResult,
  type PositionSizeSuccess,
  type RejectionCode,
  type Side,
} from './position-size.js';
export {
  evaluateSignal,
  summarizeDcaPlan,
  summarizeGridPlan,
  type ClosedResult,
  type RiskDecision,
  type RiskSignalSummary,
  type RiskState,
  type RuleRejectionCode,
  type SummaryContext,
} from './rules.js';
export { summarizeBreakoutPlan } from './summarize-breakout.js';
export { summarizeTrendPlan } from './summarize-trend.js';
export { summarizeHourlyGridPlan } from './summarize-grid-hourly.js';
