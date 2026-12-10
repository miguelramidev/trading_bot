// Tipos del breakout de tendencia operado a mano (TB-33): entrada, plan y resultado de `planBreakout`.
import type { Candle, SymbolFilters } from '../../exchange/types.js';
import type { DailyTrend } from '../../regime/daily-trend.js';
import type { RejectionCode, Side } from '../../risk/position-size.js';

/** Temporalidades en las que se busca la ruptura. */
export type BreakoutTimeframe = '4h' | '1d';

/** Vela cerrada que necesita la estrategia (una `Candle` del exchange cumple). */
export type BreakoutBar = Pick<Candle, 'openTime' | 'open' | 'high' | 'low' | 'close'>;

/** Entrada de `planBreakout`. Solo velas cerradas, de la más vieja a la más nueva. */
export interface BreakoutInput {
  timeframe: BreakoutTimeframe;
  /** Velas cerradas de la temporalidad, hasta T (la última es la de la señal). */
  candles: readonly BreakoutBar[];
  /** Tendencia diaria en T (días cerrados antes de T). */
  dailyTrend: DailyTrend;
  /** T: cierre de la última vela, ms UTC. Tiene que coincidir con `openTime + duración` de la última vela. */
  decidedAt: number;
  /** Capital de la etapa en USDT (todo el margen disponible). */
  capital: number;
  filters: SymbolFilters;
}

/** Códigos de rechazo: velas inválidas, configuración incoherente con riesgo, el take profit que cae en cero o menos, o los de `risk/` (tamaño de posición). */
export type BreakoutRejectionCode = 'invalid_candles' | 'invalid_config' | 'invalid_take_profit' | RejectionCode;

/** Plan de una operación directa: la orden límite de entrada, el stop y el take profit que el CEO pone a mano. Montos en USDT. */
export interface BreakoutPlan {
  /** Símbolo de los filtros del par; `advise` lo puede completar o reemplazar. */
  symbol: string;
  timeframe: BreakoutTimeframe;
  side: Side;
  dailyTrend: Exclude<DailyTrend, 'ninguna'>;
  /** Cierre de la vela de la señal, ms UTC. */
  decidedAt: number;
  /** Orden límite al cierre de la señal (nunca peor que el cierre), válida hasta `validUntil` (ms UTC). */
  entry: { type: 'limit'; price: number; validUntil: number };
  stopPrice: number;
  takeProfitPrice: number;
  /** Del cálculo de `risk/`: cantidad al `stepSize`, notional, apalancamiento, margen aislado, 1R y liquidación. */
  quantity: number;
  notional: number;
  leverage: number;
  marginUsdt: number;
  riskUsdt: number;
  liquidationPrice: number;
  /** 1R más el deslizamiento del stop (sale a mercado): la pérdida máxima que ve `risk/`. */
  maxLossUsdt: number;
  /** Distancias como fracción del precio de entrada, y relación ganancia/riesgo en precios ya redondeados. */
  stopPct: number;
  takeProfitPct: number;
  rewardRisk: number;
  /** Contexto para las razones del mensaje: ATR de la última vela y canal de entrada. */
  atr: number;
  channelHigh: number;
  channelLow: number;
}

/** Sin setup (no cuenta como señal), rechazo con motivo, o plan. */
export type BreakoutResult =
  | { status: 'no_setup'; code: 'insufficient_candles' | 'no_daily_trend' | 'no_breakout' }
  | { status: 'rejected'; code: BreakoutRejectionCode; reason: string }
  | { status: 'plan'; plan: BreakoutPlan };
