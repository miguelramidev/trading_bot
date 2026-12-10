// Resumen para `risk/` de un plan de breakout de tendencia (TB-33): arma el `RiskSignalSummary` que evalúa `evaluateSignal`.
import type { RiskConfig } from '../config/risk.js';
import type { BreakoutPlan } from '../strategies/breakout/types.js';
import type { RiskSignalSummary, SummaryContext } from './rules.js';

/**
 * Resumen de un plan de breakout de tendencia (operación directa a mano, `strategy: 'single'`). Escenario de referencia:
 * se llena la entrada y toca el take profit.
 *
 * - Ganancia bruta: cantidad × |take profit − entrada|.
 * - Comisiones: taker en la entrada (conservador: la límite se puede llenar como taker si la vela abre más allá) y maker en el
 *   take profit (orden límite reduce-only): `cantidad × (entrada × takerFeeRate + TP × makerFeeRate)`.
 *   `makerFeeRate` lo pasa quien llama (la de `src/config/grid.ts`, la misma fuente que usa el backtest).
 * - Funding: sobre el notional de la posición.
 * - `maxLossUsdt` y `rewardRisk` salen del plan. El régimen sale de `plan.dailyTrend` (`alcista` a `tendencia_alcista`, `bajista` a `tendencia_bajista`), no del contexto ni del detector de 4h.
 */
export function summarizeBreakoutPlan(
  plan: BreakoutPlan,
  context: Omit<SummaryContext, 'regime'>,
  risk: RiskConfig,
  makerFeeRate: number,
): RiskSignalSummary {
  const { quantity, entry, takeProfitPrice } = plan;
  return {
    strategy: 'single',
    ...context,
    regime: plan.dailyTrend === 'alcista' ? 'tendencia_alcista' : 'tendencia_bajista',
    hasStop: Number.isFinite(plan.stopPrice) && plan.stopPrice > 0,
    maxLossUsdt: plan.maxLossUsdt,
    rewardRisk: plan.rewardRisk,
    feesUsdt: quantity * (entry.price * risk.takerFeeRate + takeProfitPrice * makerFeeRate),
    fundingNotionalUsdt: plan.notional,
    expectedProfitUsdt: quantity * Math.abs(takeProfitPrice - entry.price),
  };
}
