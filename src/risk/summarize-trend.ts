// Resumen para `risk/` de un plan de la tendencia de 1h (TB-43): arma el `RiskSignalSummary` que evalúa `evaluateSignal`.
import type { RiskConfig } from '../config/risk.js';
import type { TrendPlan } from '../strategies/trend-pullback/types.js';
import type { RiskSignalSummary, SummaryContext } from './rules.js';

/**
 * Resumen de un plan de la tendencia de 1h (operación directa, `strategy: 'single'`). Escenario de referencia: se llena a mercado
 * y toca el objetivo.
 *
 * - Ganancia bruta: cantidad × |objetivo − cierre de la señal|.
 * - Comisiones: taker en la entrada y en el objetivo (acá el objetivo sale a mercado): `cantidad × (cierre + objetivo) × takerFeeRate`.
 * - Funding: sobre el notional de la posición. El deslizamiento no entra en el costo (como en el breakout); sí en `maxLossUsdt`.
 * - `maxLossUsdt` y `rewardRisk` salen del plan. El régimen sale de `plan.direction` (no del detector de 4h, que esta estrategia no mira).
 */
export function summarizeTrendPlan(
  plan: TrendPlan,
  context: Omit<SummaryContext, 'regime'>,
  risk: RiskConfig,
): RiskSignalSummary {
  const { quantity, takeProfitPrice } = plan;
  const reference = plan.entry.referencePrice;
  return {
    strategy: 'single',
    ...context,
    regime: plan.direction === 'alcista' ? 'tendencia_alcista' : 'tendencia_bajista',
    hasStop: Number.isFinite(plan.stopPrice) && plan.stopPrice > 0,
    maxLossUsdt: plan.maxLossUsdt,
    rewardRisk: plan.rewardRisk,
    feesUsdt: quantity * (reference + takeProfitPrice) * risk.takerFeeRate,
    fundingNotionalUsdt: plan.notional,
    expectedProfitUsdt: quantity * Math.abs(takeProfitPrice - reference),
  };
}
