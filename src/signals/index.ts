// Cadena compartida entre el backtest y el bot en vivo: régimen -> plan -> resumen -> reglas de riesgo.
export {
  advise,
  type Advice,
  type AdviseInput,
  type BotAdviseInput,
  type BotSignalPlan,
  type BreakoutAdviseInput,
  type BreakoutSignalPlan,
  type GridHourlyAdviseInput,
  type GridHourlySignalPlan,
  type NoSetupCode,
  type RiskRejectionCode,
  type SignalPlan,
  type StrategyRejectionCode,
  type TrendAdviseInput,
  type TrendSignalPlan,
} from './advise.js';
