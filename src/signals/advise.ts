// Cadena compartida del backtest y del bot en vivo: régimen -> plan (Grid, DCA, breakout o tendencia de 1h) -> resumen -> reglas de riesgo (TB-16, TB-33).
// Función pura (regla 7): velas cerradas, configuración, funding y estado de riesgo entran como datos; el resultado
// sale como dato. Sin red, base, reloj del sistema ni logs: registrar y persistir (por ejemplo la pausa) le toca a quien llama.
import type { BreakoutConfig } from '../config/breakout.js';
import type { DcaConfig } from '../config/dca.js';
import type { GridConfig } from '../config/grid.js';
import type { GridHourlyConfig } from '../config/grid-hourly.js';
import type { RiskConfig } from '../config/risk.js';
import type { TrendPullbackConfig } from '../config/trend-pullback.js';
import type { Candle, SymbolFilters } from '../exchange/types.js';
import type { RegimeReading } from '../regime/detector.js';
import type { HourlyTrendReading } from '../regime/hourly.js';
import { evaluateSignal, summarizeBreakoutPlan, summarizeDcaPlan, summarizeGridPlan, summarizeHourlyGridPlan, summarizeTrendPlan } from '../risk/index.js';
import type { RiskSignalSummary, RiskState, RuleRejectionCode, SummaryContext } from '../risk/rules.js';
import { planBreakout, type BreakoutPlan, type BreakoutRejectionCode } from '../strategies/breakout/index.js';
import { buildDcaPlan } from '../strategies/dca/plan.js';
import type { DailyTrendReading, DcaPlan, DcaRejectionCode } from '../strategies/dca/types.js';
import { planTrendPullback, type TrendPlan, type TrendRejectionCode } from '../strategies/trend-pullback/index.js';
import { planHourlyGrid, type HourlyGridPlan, type HourlyGridRejectionCode } from '../strategies/grid-hourly/index.js';
import { planGridNeutral, type GridPlan, type GridRejectionCode } from '../strategies/grid-neutral/plan.js';

/** Campos comunes de la entrada de `advise`. */
interface AdviseBase {
  /** Última tasa de funding conocida en T (fracción por cobro). */
  fundingRate: number;
  filters: SymbolFilters;
  /** Capital de la etapa en USDT. */
  capital: number;
  /**
   * Lo arma quien llama (backtest: la cuenta simulada; vivo: `tracking/`). `now` = T.
   * En el breakout, `now` tiene que ser el cierre exacto del intervalo de la señal (`openTime + INTERVAL_MS[timeframe]` de la última
   * vela cerrada), no el `closeTime` de Binance ni la hora del reloj.
   */
  riskState: RiskState;
}

/** Velas de 4h y tendencia diaria: las usan el Grid, el DCA y el breakout; la tendencia de 1h no. */
interface AdviseDaily extends AdviseBase {
  /** Velas de 4h cerradas; la última termina en o antes de T. */
  candles4h: readonly Candle[];
  /** Tendencia diaria al instante T (solo días cerrados); la leen el DCA y el breakout. El Grid no la usa. */
  dailyTrend: DailyTrendReading;
}

/** Entrada de `advise` para el Grid y el DCA. */
export interface BotAdviseInput extends AdviseDaily {
  strategy: 'grid' | 'dca';
  /** Velas de 1h cerradas, hasta T (la ventana de `market.historyCandles`, como en vivo). */
  candles1h: readonly Candle[];
  /** Lectura de régimen de la última vela de 4h cerrada. */
  regime: RegimeReading;
  configs: { grid: GridConfig; dca: DcaConfig; risk: RiskConfig };
}

/**
 * Entrada de `advise` para el breakout de tendencia (TB-33). Las velas de la señal son `candles4h` o `candles1d` según
 * `configs.breakout.timeframe`. `configs.grid` aporta solo la comisión maker (`makerFeeRate`, la misma fuente que usa el backtest).
 */
export interface BreakoutAdviseInput extends AdviseDaily {
  strategy: 'breakout';
  /** Velas de 1d cerradas hasta T (la variante diaria del breakout). */
  candles1d: readonly Candle[];
  configs: { grid: GridConfig; breakout: BreakoutConfig; risk: RiskConfig };
}

/**
 * Entrada de `advise` para la tendencia de 1h con retroceso del RSI (TB-43). `riskState.now` = T, el cierre exacto de la última
 * vela de 15m. `configs.risk` es el riesgo propio de la estrategia (`trendRiskConfig`), ya aplicado.
 */
export interface TrendAdviseInput extends AdviseBase {
  strategy: 'trend';
  /** Velas de 15m cerradas hasta T; la última cierra exactamente en T. */
  candles15m: readonly Candle[];
  /** Lectura de la última vela de 1h cerrada en T. */
  hourly: HourlyTrendReading;
  configs: { trend: TrendPullbackConfig; risk: RiskConfig };
}

/**
 * Entrada de `advise` para el grid de 1h (TB-44). `riskState.now` = T, un cierre de 1h. `configs.risk` es el riesgo propio de la
 * estrategia (`gridHourlyConfig.risk`), ya aplicado.
 */
export interface GridHourlyAdviseInput extends AdviseBase {
  strategy: 'grid1h';
  /** Velas de 1h cerradas hasta T; la última cierra exactamente en T. */
  candles1h: readonly Candle[];
  /** Lectura de la última vela de 1h cerrada en T. */
  hourly: HourlyTrendReading;
  configs: { gridHourly: GridHourlyConfig; risk: RiskConfig };
}

/** Entrada de `advise`. */
export type AdviseInput = BotAdviseInput | BreakoutAdviseInput | TrendAdviseInput | GridHourlyAdviseInput;

/** Motivos de "no hay setup": no cuentan como señal. */
export type NoSetupCode = 'not_lateral' | 'regime_not_trending' | 'daily_trend_against' | 'daily_trend_none' | 'daily_trend_no_data' | 'no_pullback' | 'insufficient_candles' | 'grid_paused' | 'breakout_archived' | 'no_daily_trend' | 'no_breakout' | 'trend_not_aligned' | 'no_rsi_cross' | 'regime_not_grid' | 'range_width_out' | 'close_outside_range';

/** Código de rechazo de la estrategia con el prefijo de las métricas (`grid:min_notional_per_grid`). */
export type StrategyRejectionCode = `grid:${GridRejectionCode}` | `dca:${DcaRejectionCode}` | `breakout:${BreakoutRejectionCode}` | `trend:${TrendRejectionCode}` | `grid1h:${HourlyGridRejectionCode}`;

/** Motivo cuando el Grid está pausado por configuración (`configs.grid.enabled === false`, TB-28): no es una señal, `none`. */
export const GRID_PAUSED_REASON = 'El Futures Grid neutral está en pausa por configuración (TB-28): no se arman planes de Grid.';

/** Motivo cuando el breakout está archivado por configuración (`configs.breakout.enabled === false`, TB-34): no es una señal, `none`. */
export const BREAKOUT_ARCHIVED_REASON = 'El breakout de tendencia está archivado por configuración (TB-34): no se arman planes de breakout.';

/** Código de rechazo de `risk/` con el prefijo de las métricas (`risk:max_open_bots`). */
export type RiskRejectionCode = `risk:${RuleRejectionCode}`;

/** Plan de una señal con su estrategia (`kind`), para no adivinar el tipo por los campos del plan. */
export type SignalPlan =
  | ({ kind: 'grid' } & GridPlan)
  | ({ kind: 'dca' } & DcaPlan)
  | ({ kind: 'breakout' } & BreakoutPlan)
  | ({ kind: 'trend' } & TrendPlan)
  | ({ kind: 'grid1h' } & HourlyGridPlan);

/** Plan de las estrategias con bot de Binance (Grid y DCA). */
export type BotSignalPlan = Extract<SignalPlan, { kind: 'grid' | 'dca' }>;

/** Plan de la tendencia de 1h, con su `kind`. */
export type TrendSignalPlan = Extract<SignalPlan, { kind: 'trend' }>;

/** Plan del grid de 1h, con su `kind`. */
export type GridHourlySignalPlan = Extract<SignalPlan, { kind: 'grid1h' }>;

/** Plan del breakout de tendencia, con su `kind`. */
export type BreakoutSignalPlan = Extract<SignalPlan, { kind: 'breakout' }>;

/**
 * Resultado de `advise`. `none` no es una señal; todo lo demás sí (emitida): rechazada por la estrategia,
 * rechazada por `risk/` (`pause: true` con `stage_drawdown`: quien llama tiene que persistir la pausa) o aprobada.
 * `P` es el tipo de plan de la señal; por defecto el de Grid y DCA (lo que consume el motor del backtest).
 */
export type Advice<P extends SignalPlan = BotSignalPlan> =
  | { kind: 'none'; code: NoSetupCode; reason?: string }
  | { kind: 'strategy_rejected'; code: StrategyRejectionCode; reason: string }
  | { kind: 'risk_rejected'; code: RiskRejectionCode; reason: string; pause?: true }
  | { kind: 'signal'; plan: P; summary: RiskSignalSummary };

/** Resultado de armar el plan, antes de pasar por `risk/`. */
type PlanOutcome<P extends SignalPlan> = Advice<P> | { kind: 'plan'; plan: P; summary: RiskSignalSummary };

function planGrid(input: BotAdviseInput): PlanOutcome<BotSignalPlan> {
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
  return { kind: 'plan', plan: { kind: 'grid', ...result }, summary: summarizeGridPlan(result, context, configs.risk) };
}

function planDca(input: BotAdviseInput): PlanOutcome<BotSignalPlan> {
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
  return { kind: 'plan', plan: { kind: 'dca', ...result.plan }, summary: summarizeDcaPlan(result.plan, context, configs.risk) };
}

/** Motivo cuando la tendencia diaria todavía no tiene lectura (el breakout no tiene plan hasta tenerla). */
const BREAKOUT_NO_DATA_REASON = 'Todavía no hay una lectura válida de la tendencia diaria (faltan días cerrados seguidos): no hay plan de breakout.';

function planBreakoutAdvice(input: BreakoutAdviseInput): PlanOutcome<BreakoutSignalPlan> {
  const { configs, dailyTrend, fundingRate } = input;
  if (!configs.breakout.enabled) return { kind: 'none', code: 'breakout_archived', reason: BREAKOUT_ARCHIVED_REASON };
  if (dailyTrend === 'sin_datos') return { kind: 'none', code: 'daily_trend_no_data', reason: BREAKOUT_NO_DATA_REASON };
  const decidedAt = new Date(input.riskState.now).getTime();
  if (!Number.isFinite(decidedAt)) {
    return { kind: 'risk_rejected', code: 'risk:invalid_input', reason: 'La hora de la decisión (riskState.now) no es válida.' };
  }
  const { timeframe } = configs.breakout;
  const candles = timeframe === '4h' ? input.candles4h : input.candles1d;
  const result = planBreakout(
    {
      timeframe,
      candles,
      dailyTrend,
      // T (`riskState.now`): `planBreakout` rechaza si la última vela no es la última cerrada en T.
      decidedAt,
      capital: input.capital,
      filters: input.filters,
    },
    configs.breakout,
    configs.risk,
  );
  if (result.status === 'no_setup') return { kind: 'none', code: result.code };
  if (result.status === 'rejected') return { kind: 'strategy_rejected', code: `breakout:${result.code}`, reason: result.reason };
  // El régimen del resumen sale de la tendencia diaria del plan (lo deriva `summarizeBreakoutPlan`), no del detector de 4h.
  const summary = summarizeBreakoutPlan(result.plan, { capital: input.capital, fundingRate }, configs.risk, configs.grid.makerFeeRate);
  return { kind: 'plan', plan: { kind: 'breakout', ...result.plan }, summary };
}

function planTrendAdvice(input: TrendAdviseInput): PlanOutcome<TrendSignalPlan> {
  const { configs, fundingRate } = input;
  const decidedAt = new Date(input.riskState.now).getTime();
  if (!Number.isFinite(decidedAt)) {
    return { kind: 'risk_rejected', code: 'risk:invalid_input', reason: 'La hora de la decisión (riskState.now) no es válida.' };
  }
  const result = planTrendPullback(
    { candles15m: input.candles15m, hourly: input.hourly, decidedAt, capital: input.capital, filters: input.filters },
    configs.trend,
    configs.risk,
  );
  if (result.status === 'no_setup') return { kind: 'none', code: result.code };
  if (result.status === 'rejected') return { kind: 'strategy_rejected', code: `trend:${result.code}`, reason: result.reason };
  const summary = summarizeTrendPlan(result.plan, { capital: input.capital, fundingRate }, configs.risk);
  return { kind: 'plan', plan: { kind: 'trend', ...result.plan }, summary };
}

function planGridHourlyAdvice(input: GridHourlyAdviseInput): PlanOutcome<GridHourlySignalPlan> {
  const { configs, fundingRate } = input;
  const decidedAt = new Date(input.riskState.now).getTime();
  if (!Number.isFinite(decidedAt)) {
    return { kind: 'risk_rejected', code: 'risk:invalid_input', reason: 'La hora de la decisión (riskState.now) no es válida.' };
  }
  const result = planHourlyGrid(
    { candles1h: input.candles1h, hourly: input.hourly, decidedAt, capital: input.capital, filters: input.filters },
    configs.gridHourly,
    configs.risk,
  );
  if (result.status === 'no_setup') return { kind: 'none', code: result.code };
  if (result.status === 'rejected') return { kind: 'strategy_rejected', code: `grid1h:${result.code}`, reason: result.reason };
  const summary = summarizeHourlyGridPlan(result.plan, { capital: input.capital, fundingRate }, configs.risk);
  return { kind: 'plan', plan: { kind: 'grid1h', ...result.plan }, summary };
}

/** Pasa el plan por `evaluateSignal`: si no cumple las reglas de `risk/`, el rechazo lleva el prefijo `risk:`. */
function applyRisk<P extends SignalPlan>(outcome: PlanOutcome<P>, input: AdviseInput): Advice<P> {
  if (outcome.kind !== 'plan') return outcome;
  const decision = evaluateSignal(outcome.summary, input.riskState, input.configs.risk);
  if (decision.ok) return { kind: 'signal', plan: outcome.plan, summary: outcome.summary };
  const rejected = { kind: 'risk_rejected', code: `risk:${decision.code}`, reason: decision.reason } as const;
  if (decision.code === 'stage_drawdown') return { ...rejected, pause: true };
  return rejected;
}

/**
 * Evalúa una estrategia en un par con velas cerradas hasta T: arma el plan, lo resume y lo pasa por `evaluateSignal`.
 * Ninguna señal sale sin pasar por `risk/` ni sin stop (lo exige `evaluateSignal`). El plan de la señal lleva su `kind`.
 */
export function advise(input: BotAdviseInput): Advice;
export function advise(input: BreakoutAdviseInput): Advice<BreakoutSignalPlan>;
export function advise(input: TrendAdviseInput): Advice<TrendSignalPlan>;
export function advise(input: GridHourlyAdviseInput): Advice<GridHourlySignalPlan>;
export function advise(input: AdviseInput): Advice<SignalPlan>;
export function advise(input: AdviseInput): Advice<SignalPlan> {
  if (input.strategy === 'grid1h') return applyRisk(planGridHourlyAdvice(input), input);
  if (input.strategy === 'trend') return applyRisk(planTrendAdvice(input), input);
  if (input.strategy === 'breakout') return applyRisk(planBreakoutAdvice(input), input);
  return applyRisk(input.strategy === 'grid' ? planGrid(input) : planDca(input), input);
}
