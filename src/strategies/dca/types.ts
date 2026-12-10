// Tipos del asesor de Futures DCA: entrada, plan, campos de Binance y resultados (TB-7).
import type { Regime } from '../../regime/detector.js';
import type { DailyTrend } from '../../regime/daily-trend.js';
import type { Candle, SymbolFilters } from '../../exchange/types.js';
import type { RejectionCode, Side } from '../../risk/position-size.js';

/** Vela cerrada que necesita el asesor (una `Candle` del exchange cumple). */
export type DcaBar = Pick<Candle, 'openTime' | 'open' | 'high' | 'low' | 'close'>;

/**
 * Lectura de la tendencia diaria que recibe el asesor: la de `dailyTrendSeries`, o `sin_datos` si todavía no hay lectura válida
 * (sin días cerrados, o menos de 51 días seguidos hacia atrás porque la serie recién empieza o se reinició por un hueco).
 */
export type DailyTrendReading = DailyTrend | 'sin_datos';

/** Entrada del asesor. Solo velas cerradas, de la más vieja a la más nueva. */
export interface DcaInput {
  /** Régimen confirmado de 4h (`RegimeReading.confirmed`). */
  regime: Regime;
  /** Tendencia diaria al instante de la decisión (`dailyTrendSeries` leída en el último día cerrado). El long exige `alcista`; el short, `bajista`. */
  dailyTrend: DailyTrendReading;
  /** Velas de 1h cerradas; la última es la de confirmación. */
  candles1h: readonly DcaBar[];
  /** Velas de 4h cerradas. */
  candles4h: readonly DcaBar[];
  /** Capital de la etapa en USDT (todo el margen disponible). */
  capital: number;
  filters: SymbolFilters;
}

/** Una de las órdenes del plan (la base y las n DCA). Montos en USDT. */
export interface DcaOrder {
  /** `base` a mercado; `dca`, límite a `index` ATR de la entrada. */
  kind: 'base' | 'dca';
  /** 0 para la base; k (1 a n) para la orden DCA k. */
  index: number;
  /** Precio estimado, redondeado al `tickSize`; la base se llena a mercado: entrada con el deslizamiento en contra. */
  price: number;
  /** Cantidad que arma Binance: margen × apalancamiento / precio, truncada al `stepSize`. */
  quantity: number;
  /** cantidad × precio. */
  notional: number;
  /** Margen de la orden en USDT: base y DCA 1 como los campos del bloque; DCA k = DCA 1 × multiplicador^(k−1). */
  margin: number;
}

/** Campos del bloque "Configurar en Binance" (Futures DCA). Los porcentajes son fracciones (0.015 = 1,5%). */
export interface BinanceDcaFields {
  /** ATR / precio de entrada. */
  priceDeviation: number;
  takeProfitTarget: number;
  /** Margen de la orden base en USDT, a 2 decimales (hacia abajo; hacia arriba si no, no llegaría al mínimo del par). */
  baseOrderMargin: number;
  /** Margen de la primera orden DCA en USDT, a 2 decimales; la DCA k vale este margen × multiplicador^(k−1). */
  dcaOrderMargin: number;
  /** Cantidad n de órdenes DCA elegida. */
  maxDcaOrders: number;
  leverage: number;
  /** Siempre 1: la orden k queda a k veces la desviación (k ATR de la entrada). */
  priceDeviationMultiplier: 1;
  dcaOrderAmountMultiplier: number;
  /** Orden base a mercado al crear el bot. */
  startCondition: 'instant';
  /** SL% desde el precio de la orden base. */
  stopLossPct: number;
  /** Siempre true: "terminar tras esta ronda" para que no reabra solo. */
  endAfterRound: true;
  /** Siempre false: con capital chico no se infla el riesgo. */
  autoAddMargin: false;
}

/** Datos para explicar la señal. */
export interface DcaContext {
  /** EMA20 de 1h en la vela de confirmación (el período sale de la config). */
  emaFast: number;
  /** EMA50 de 1h. */
  emaSlow: number;
  rsi: number;
  /** ATR de 1h. */
  atr: number;
  /** ADX de 4h. */
  adx4h: number;
  /** EMA50 de 4h (candidato a stop). */
  ema4h: number;
  /** Último mínimo (long) o máximo (short) de las últimas `swingCandles` velas de 4h (candidato a stop). */
  swingLevel: number;
  /** Cuál de los dos candidatos quedó como stop (el más lejos de la entrada). */
  stopSource: 'ema4h' | 'swing';
}

/** Plan de un Futures DCA listo para el bloque "Configurar en Binance". */
export interface DcaPlan {
  symbol: string;
  side: Side;
  /** `openTime` de la vela de 1h de confirmación. */
  signalCandleOpenTime: number;
  /** Precio de referencia de la orden base: cierre de la vela de confirmación. */
  entryPrice: number;
  /** Órdenes DCA elegidas (n, entre `minDcaOrders` y `maxDcaOrders`). */
  dcaOrderCount: number;
  /** Por qué no hubo una orden DCA más: motivo del intento con n + 1. `null` si n es el máximo configurado. */
  dcaOrderCountLimit: { code: DcaRejectionCode; reason: string } | null;
  /** Base y las n órdenes DCA, en ese orden. */
  orders: readonly DcaOrder[];
  totalQuantity: number;
  totalNotional: number;
  totalMargin: number;
  /** Precio promedio con todas las órdenes llenas. */
  worstCaseAveragePrice: number;
  /** Precio del stop, redondeado al `tickSize` hacia afuera (más lejos de la entrada). */
  stopPrice: number;
  /** Precio del take profit si solo se llena la base. */
  takeProfitPriceFromEntry: number;
  /** Precio del take profit con todas las órdenes llenas. */
  takeProfitPriceWorstCase: number;
  /** Pérdida máxima en USDT: todo lleno y toca el stop, con comisiones y el deslizamiento en contra en la base (a mercado) y en el stop. Usa las cantidades sin truncar al step (conservador). */
  maxLossUsdt: number;
  /** Precio estimado de liquidación con todo lleno (margen aislado). */
  liquidationPrice: number;
  leverage: number;
  binance: BinanceDcaFields;
  context: DcaContext;
}

/** Motivos de "sin entrada" (no es un error: simplemente no hay señal ahora). */
export type NoEntryCode = 'regime_not_trending' | 'daily_trend_against' | 'daily_trend_none' | 'daily_trend_no_data' | 'no_pullback';

/** Motivos de rechazo propios, además de los de `calculatePositionSize`. */
export type DcaRejectionCode = RejectionCode | 'insufficient_candles' | 'stop_too_close' | 'risk_budget';

/** Resultado del asesor: plan, sin entrada o rechazo (motivo en español). */
export type DcaResult =
  | { status: 'plan'; plan: DcaPlan }
  | { status: 'no_entry'; code: NoEntryCode; reason: string }
  | { status: 'rejected'; code: DcaRejectionCode; reason: string };

/** Resultado de `shouldCloseDca`. */
export interface DcaCloseDecision {
  close: boolean;
  reason: string;
}
