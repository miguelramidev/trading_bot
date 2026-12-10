// Cadena compartida del backtest y del bot en vivo: régimen -> plan (Grid o DCA) -> resumen -> reglas de riesgo (TB-16).
// Función pura (regla 7): velas cerradas, configuración, funding y estado de riesgo entran como datos; el resultado
// sale como dato. Sin red, base, reloj del sistema ni logs: registrar y persistir (por ejemplo la pausa) le toca a quien llama.
import type { DcaConfig } from '../config/dca.js';
import type { GridConfig } from '../config/grid.js';
import type { RiskConfig } from '../config/risk.js';
import type { Candle, SymbolFilters } from '../exchange/types.js';
import type { RegimeReading } from '../regime/detector.js';
import { evaluateSignal, summarizeDcaPlan, summarizeGridPlan } from '../risk/rules.js';
import type { RiskSignalSummary, RiskState, RuleRejectionCode, SummaryContext } from '../risk/rules.js';
import { buildDcaPlan } from '../strategies/dca/plan.js';
import type { DailyTrendReading, DcaPlan, DcaRejectionCode } from '../strategies/dca/types.js';
import { planGridNeutral, type GridPlan, type GridRejectionCode } from '../strategies/grid-neutral/plan.js';

/** Entrada de `advise`. */
export interface AdviseInput {
  strategy: 'grid' | 'dca';
  /** Velas de 1h cerradas, hasta T (la ventana de `market.historyCandles`, como en vivo). */
  candles1h: readonly Candle[];
  /** Velas de 4h cerradas; la última termina en o antes de T. */
  candles4h: readonly Candle[];
  /** Lectura de régimen de la última vela de 4h cerrada. */
  regime: RegimeReading;
  /** Tendencia diaria al instante T (solo días cerrados); la leen el DCA y, más adelante, la estrategia de tendencia. El Grid no la usa. */
  dailyTrend: DailyTrendReading;
  /** Última tasa de funding conocida en T (fracción por cobro). */
  fundingRate: number;
  filters: SymbolFilters;
  /** Capital de la etapa en USDT. */
  capital: number;
  /** Lo arma quien llama (backtest: la cuenta simulada; vivo: `tracking/`). `now` = T. */
  riskState: RiskState;
  configs: { grid: GridConfig; dca: DcaConfig; risk: RiskConfig };
}

/** Motivos de "no hay setup": no cuentan como señal. */
export type NoSetupCode = 'not_lateral' | 'regime_not_trending' | 'daily_trend_against' | 'daily_trend_none' | 'daily_trend_no_data' | 'no_pullback' | 'insufficient_candles' | 'grid_paused';

/** Código de rechazo de la estrategia con el prefijo de las métricas (`grid:min_notional_per_grid`). */
export type StrategyRejectionCode = `grid:${GridRejectionCode}` | `dca:${DcaRejectionCode}`;

/** Motivo cuando el Grid está pausado por configuración (`configs.grid.enabled === false`, TB-28): no es una señal, `none`. */
export const GRID_PAUSED_REASON = 'El Futures Grid neutral está en pausa por configuración (TB-28): no se arman planes de Grid.';

/** Código de rechazo de `risk/` con el prefijo de las métricas (`risk:max_open_bots`). */
export type RiskRejectionCode = `risk:${RuleRejectionCode}`;

/**
 * Resultado de `advise`. `none` no es una señal; todo lo demás sí (emitida): rechazada por la estrategia,
 * rechazada por `risk/` (`pause: true` con `stage_drawdown`: quien llama tiene que persistir la pausa) o aprobada.
 */
export type Advice =
  | { kind: 'none'; code: NoSetupCode; reason?: string }
  | { kind: 'strategy_rejected'; code: StrategyRejectionCode; reason: string }
  | { kind: 'risk_rejected'; code: RiskRejectionCode; reason: string; pause?: true }
  | { kind: 'signal'; plan: GridPlan | DcaPlan; summary: RiskSignalSummary };

/** Resultado de armar el plan, antes de pasar por `risk/`. */
type PlanOutcome = Advice | { kind: 'plan'; plan: GridPlan | DcaPlan; summary: RiskSignalSummary };

function planGrid(input: AdviseInput): PlanOutcome {
  const { configs, regime, fundingRate } = input;
  if (!configs.grid.enabled) return { kind: 'none', code: 'grid_paused', reason: GRID_PAUSED_REASON };
  const result = planGridNeutral({
    capital: input.capital,
    candles: input.candles4h,
    regime,
    funding: { lastFundingRate: fundingRate },
    filters: input.filters,
    config: configs.grid,
    riskConfig: configs.risk,
  });
  if (!result.ok) {
    if (result.code === 'not_lateral' || result.code === 'insufficient_candles') return { kind: 'none', code: result.code };
    return { kind: 'strategy_rejected', code: `grid:${result.code}`, reason: result.reason };
  }
  const context: SummaryContext = { capital: input.capital, regime: regime.confirmed, fundingRate };
  return { kind: 'plan', plan: result, summary: summarizeGridPlan(result, context, configs.risk) };
}

function planDca(input: AdviseInput): PlanOutcome {
  const { configs, regime, fundingRate } = input;
  const result = buildDcaPlan(
    { regime: regime.confirmed, dailyTrend: input.dailyTrend, candles1h: input.candles1h, candles4h: input.candles4h, capital: input.capital, filters: input.filters },
    configs.dca,
    configs.risk,
  );
  if (result.status === 'no_entry') {
    // Los de la tendencia diaria llevan su motivo (no son una señal ni un rechazo de riesgo); los demás, solo el código.
    const isDailyTrend = result.code.startsWith('daily_trend_');
    return isDailyTrend ? { kind: 'none', code: result.code, reason: result.reason } : { kind: 'none', code: result.code };
  }
  if (result.status === 'rejected') {
    if (result.code === 'insufficient_candles') return { kind: 'none', code: result.code };
    return { kind: 'strategy_rejected', code: `dca:${result.code}`, reason: result.reason };
  }
  const context: SummaryContext = { capital: input.capital, regime: regime.confirmed, fundingRate };
  return { kind: 'plan', plan: result.plan, summary: summarizeDcaPlan(result.plan, context, configs.risk) };
}

/**
 * Evalúa una estrategia en un par con velas cerradas hasta T: arma el plan, lo resume y lo pasa por `evaluateSignal`.
 * Ninguna señal sale sin pasar por `risk/` ni sin stop (lo exige `evaluateSignal`).
 */
export function advise(input: AdviseInput): Advice {
  const outcome = input.strategy === 'grid' ? planGrid(input) : planDca(input);
  if (outcome.kind !== 'plan') return outcome;

  const decision = evaluateSignal(outcome.summary, input.riskState, input.configs.risk);
  if (decision.ok) return { kind: 'signal', plan: outcome.plan, summary: outcome.summary };
  const rejected = { kind: 'risk_rejected', code: `risk:${decision.code}`, reason: decision.reason } as const;
  if (decision.code === 'stage_drawdown') return { ...rejected, pause: true };
  return rejected;
}
