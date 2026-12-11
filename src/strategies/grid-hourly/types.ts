// Tipos del grid de 1h (TB-40/TB-44): entrada, plan y resultado de `planHourlyGrid`.
import type { Candle, SymbolFilters } from '../../exchange/types.js';
import type { HourlyTrendReading } from '../../regime/hourly.js';

/** Vela de 1h que necesita la estrategia (una `Candle` del exchange cumple). */
export type HourlyGridBar = Pick<Candle, 'openTime' | 'high' | 'low' | 'close'>;

/** Entrada de `planHourlyGrid`. Solo velas cerradas, de la más vieja a la más nueva. */
export interface HourlyGridInput {
  /** Velas de 1h cerradas hasta T; la última cierra exactamente en `decidedAt`. Al menos `rangeCandles`. */
  candles1h: readonly HourlyGridBar[];
  /** Lectura de la última vela de 1h cerrada en T (`readHourlyTrend`). */
  hourly: HourlyTrendReading;
  /** T: un cierre de 1h, ms UTC. */
  decidedAt: number;
  /** Capital realizado del momento (compuesto), en USDT. */
  capital: number;
  filters: SymbolFilters;
}

/** Motivos por los que no hay setup (no es un rechazo: el mercado no cumple las condiciones de entrada). */
export type HourlyGridNoSetupCode =
  | 'insufficient_candles'
  | 'regime_not_grid'
  | 'range_width_out'
  | 'close_outside_range';

/** Códigos de rechazo del plan (el setup existe pero no se puede armar). */
export type HourlyGridRejectionCode =
  | 'invalid_input'
  | 'invalid_candles'
  | 'stale_hourly'
  | 'range_too_narrow'
  | 'low_profit'
  | 'max_leverage';

/** Plan de un grid de 1h: rango, grillas, tamaño y umbrales de salida por PnL. Montos en USDT. */
export interface HourlyGridPlan {
  symbol: string;
  /** Cierre de la vela de la decisión (T), ms UTC. */
  decidedAt: number;
  lowerPrice: number;
  upperPrice: number;
  /** (techo − piso) ÷ piso. */
  rangeWidthPct: number;
  /** Cierre de la vela de la decisión. */
  decisionClose: number;
  /** N (intervalos): lo que el formulario de Binance llama "cantidad de grillas". */
  grids: number;
  /** N + 1 niveles, del piso al techo, redondeados al tick. */
  levels: readonly number[];
  quantityPerGrid: number;
  notional: number;
  leverage: number;
  /** `capitalFraction` × capital. */
  gridCapitalUsdt: number;
  /** 1R = `stopLossPct` × capital del grid. */
  riskUsdt: number;
  /** −`riskUsdt`: PnL total del grid en o por debajo del cual se sale. */
  stopLossUsdt: number;
  /** `takeProfitPct` × capital del grid. */
  takeProfitUsdt: number;
  /** Peor caso para `worst_case_loss`: el stop más la salida taker con deslizamiento de un lado entero. */
  maxLossUsdt: number;
  makerFeeRate: number;
  /** Lectura de 1h de la decisión (va al contexto). */
  hourly: HourlyTrendReading;
  rangeWindowHours: 24 | 48;
}

/** Resultado: sin setup, rechazo con motivo (en español) o plan. */
export type HourlyGridResult =
  | { status: 'no_setup'; code: HourlyGridNoSetupCode }
  | { status: 'rejected'; code: HourlyGridRejectionCode; reason: string }
  | { status: 'plan'; plan: HourlyGridPlan };
