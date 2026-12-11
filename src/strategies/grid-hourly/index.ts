// Grid de 1h (TB-40/TB-44): plan del grid neutral sobre el rango de las últimas 24 o 48 velas de 1h, con salida por PnL. Hoy solo lo usa el backtest.
export { planHourlyGrid } from './plan.js';
export type {
  HourlyGridBar,
  HourlyGridInput,
  HourlyGridNoSetupCode,
  HourlyGridPlan,
  HourlyGridRejectionCode,
  HourlyGridResult,
} from './types.js';
