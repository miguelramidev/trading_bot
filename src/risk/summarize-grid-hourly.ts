// Resumen para `risk/` de un plan del grid de 1h (TB-44): arma el `RiskSignalSummary` que evalúa `evaluateSignal`.
import type { RiskConfig } from '../config/risk.js';
import type { HourlyGridPlan } from '../strategies/grid-hourly/types.js';
import type { RiskSignalSummary, SummaryContext } from './rules.js';

/**
 * Resumen de un plan del grid de 1h. Escenario de referencia: el grid llega al take profit (decisión 1 del CEO: `cost_to_profit`
 * contra el +3% del capital del grid, no contra una vuelta en la grilla más angosta como el Grid de 4h).
 *
 * - Ganancia: `plan.takeProfitUsdt`.
 * - Comisiones: llenar un lado entero con maker y cerrarlo con taker, `(maker + taker) × nocional`.
 * - Funding: cantidad × suma de los `ceil(N × gridFundingSideFraction)` niveles más caros de `levels[1..N]` (la regla de `summarizeGridPlan`).
 * - `maxLossUsdt` es el peor caso del plan (decisión 6). Sin `rewardRisk`: la relación la fija la configuración. Régimen `lateral`.
 */
export function summarizeHourlyGridPlan(
  plan: HourlyGridPlan,
  context: Omit<SummaryContext, 'regime'>,
  risk: RiskConfig,
): RiskSignalSummary {
  const { quantityPerGrid: quantity, levels, grids } = plan;
  const filled = Math.ceil(grids * risk.gridFundingSideFraction);
  const exposedLevels = levels.slice(1).sort((a, b) => b - a).slice(0, filled);
  return {
    strategy: 'grid',
    ...context,
    regime: 'lateral',
    hasStop: plan.stopLossUsdt < 0,
    maxLossUsdt: plan.maxLossUsdt,
    feesUsdt: (plan.makerFeeRate + risk.takerFeeRate) * plan.notional,
    fundingNotionalUsdt: quantity * exposedLevels.reduce((sum, level) => sum + level, 0),
    expectedProfitUsdt: plan.takeProfitUsdt,
  };
}
