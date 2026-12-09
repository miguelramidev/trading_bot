// Cadena compartida entre el backtest y el bot en vivo: régimen -> plan -> resumen -> reglas de riesgo.
export {
  advise,
  type Advice,
  type AdviseInput,
  type NoSetupCode,
  type RiskRejectionCode,
  type StrategyRejectionCode,
} from './advise.js';
