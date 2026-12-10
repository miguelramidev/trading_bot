// Asesor de Futures DCA a favor de la tendencia (TB-7): plan de entrada en retroceso y aviso de cierre.
export { buildDcaPlan } from './plan.js';
export { shouldCloseDca } from './close.js';
export { armDcaOrders, dcaLevels, dcaStopPrice, dcaTakeProfitPrice, type DcaLevels } from './levels.js';
export { detectPullback, type PullbackEntry, type PullbackResult } from './entry.js';
export { computeStop, type StopLevels } from './stop.js';
export type {
  BinanceDcaFields,
  DailyTrendReading,
  DcaBar,
  DcaCloseDecision,
  DcaContext,
  DcaInput,
  DcaOrder,
  DcaPlan,
  DcaRejectionCode,
  DcaResult,
  NoEntryCode,
} from './types.js';
