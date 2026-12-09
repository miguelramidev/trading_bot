// Asesor de Futures Grid neutral (mercado lateral): arma el plan y dice cuándo recomendar cerrarlo.
export {
  planGridNeutral,
  type GridPlan,
  type GridPlanContext,
  type GridPlanInput,
  type GridPlanResult,
  type GridRejection,
  type GridRejectionCode,
} from './plan.js';
export { shouldCloseGrid, type GridCloseDecision } from './close.js';
