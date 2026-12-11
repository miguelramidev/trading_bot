// Tipos de la tendencia de 1h con retroceso (TB-40/TB-43): entrada, plan y resultado de `planTrendPullback`.
import type { Candle, SymbolFilters } from '../../exchange/types.js';
import type { HourlyTrendReading } from '../../regime/hourly.js';
import type { RejectionCode, Side } from '../../risk/position-size.js';

/** Modo del stop: `atr` es la variante A (ATR de 15m) y `swing` la B (último pivote confirmado). */
export type TrendStopMode = 'atr' | 'swing';

/** Vela de 15m que necesita la estrategia (una `Candle` del exchange cumple). */
export type TrendBar = Pick<Candle, 'openTime' | 'open' | 'high' | 'low' | 'close'>;

/** Entrada de `planTrendPullback`. Solo velas cerradas, de la más vieja a la más nueva. */
export interface TrendInput {
  /** Velas de 15m cerradas hasta T; la última es la de la señal y cierra exactamente en `decidedAt`. */
  candles15m: readonly TrendBar[];
  /** Lectura de la última vela de 1h cerrada en T. */
  hourly: HourlyTrendReading;
  /** T: cierre de la última vela de 15m, ms UTC. */
  decidedAt: number;
  /** Capital realizado del momento (compuesto), en USDT. */
  capital: number;
  filters: SymbolFilters;
}

/** Códigos de rechazo propios de la estrategia, más los de `risk/` (tamaño de posición). */
export type TrendRejectionCode =
  | 'invalid_config'
  | 'invalid_candles'
  | 'stale_hourly'
  | 'no_swing'
  | 'swing_wrong_side'
  | 'invalid_take_profit'
  | RejectionCode;

/** Plan de una operación directa: entrada a mercado en la apertura siguiente, stop y objetivo. Montos en USDT. */
export interface TrendPlan {
  symbol: string;
  stopMode: TrendStopMode;
  side: Side;
  direction: 'alcista' | 'bajista';
  /** Cierre de la vela de 15m de la señal, ms UTC. */
  decidedAt: number;
  /** Entrada a mercado en la apertura siguiente; `referencePrice` es el cierre de la señal (con él se calcularon stop, objetivo y cantidad). */
  entry: { type: 'market'; referencePrice: number };
  stopPrice: number;
  takeProfitPrice: number;
  /** Del cálculo de `risk/`: cantidad al `stepSize`, notional, apalancamiento, margen aislado, 1R y liquidación. */
  quantity: number;
  notional: number;
  leverage: number;
  marginUsdt: number;
  riskUsdt: number;
  liquidationPrice: number;
  /** 1R más el deslizamiento de la entrada y del stop (los dos salen a mercado): la pérdida máxima que ve `risk/`. */
  maxLossUsdt: number;
  /** Distancias como fracción del cierre de la señal, y relación ganancia/riesgo en ticks enteros. */
  stopPct: number;
  takeProfitPct: number;
  rewardRisk: number;
  /** Lo que vio la decisión (va al contexto de la operación). `swingIndexAgo` es null en la variante A. */
  rsiPrev: number;
  rsi: number;
  atr: number;
  swingIndexAgo: number | null;
  hourly: HourlyTrendReading;
}

/** Sin setup (no cuenta como señal), rechazo con motivo, o plan. */
export type TrendResult =
  | {
      status: 'no_setup';
      code: 'insufficient_candles' | 'regime_not_trending' | 'trend_not_aligned' | 'no_rsi_cross';
    }
  | { status: 'rejected'; code: TrendRejectionCode; reason: string }
  | { status: 'plan'; plan: TrendPlan };
