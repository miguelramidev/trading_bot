// Tipos públicos de src/exchange/: velas, filtros de par, funding (actual e histórico) y la interfaz ExchangeAdapter.
// Los usan el resto del bot y los tests; ningún otro módulo importa el SDK de Binance.
import type { Logger } from 'pino';

/** Temporalidades soportadas. '5m' (TB-41) y '15m' (TB-6) quedan para `candles:sync`; '1d' (día UTC, abre 00:00) es para el filtro de tendencia diaria (TB-30); el modo papel sigue 1h, 4h y 1d. */
export const INTERVALS = ['5m', '15m', '1h', '4h', '1d'] as const;

/** Temporalidad de una vela. */
export type Interval = (typeof INTERVALS)[number];

/** Duración de cada temporalidad en milisegundos. */
export const INTERVAL_MS: Record<Interval, number> = {
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000,
};

/** Par más temporalidad: identifica una serie de velas. */
export interface SeriesKey {
  symbol: string;
  interval: Interval;
}

/** Vela cerrada. Compatible con `RegimeBar`. Tiempos en ms UTC; precios y volúmenes ya convertidos a número. */
export interface Candle {
  symbol: string;
  interval: Interval;
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume: number;
  trades: number;
}

/** Filtros de un par (exchangeInfo). Los decimales salen del texto de Binance ("0.0010" da 3). */
export interface SymbolFilters {
  symbol: string;
  tickSize: number;
  tickDecimals: number;
  stepSize: number;
  stepDecimals: number;
  minQty: number;
  /** En USDT. */
  minNotional: number;
}

/** Funding de un par (premiumIndex). La tasa es una fracción, como la entrega Binance (0.0001 = 0,01 %). */
export interface Funding {
  symbol: string;
  markPrice: number;
  lastFundingRate: number;
  nextFundingTime: number;
  time: number;
}

/** Una fila del funding histórico (fundingRate). La tasa es una fracción (0.0001 = 0,01 %); `markPrice` es null si Binance la manda vacía (filas viejas). */
export interface FundingRateRow {
  symbol: string;
  /** ms UTC, tal cual lo entrega Binance. */
  fundingTime: number;
  fundingRate: number;
  markPrice: number | null;
}

/** Estado de la conexión del websocket. */
export type StreamState = 'connecting' | 'open' | 'down';

/** Callbacks de la suscripción a velas. */
export interface KlineHandlers {
  /** Solo velas cerradas (`k.x === true`). */
  onCandle(candle: Candle): void;
  /** Después de resincronizar el reloj. */
  onOpen(info: { reconnect: boolean }): void;
  onDown(reason: string): void;
}

/** Suscripción activa a velas. */
export interface KlineSubscription {
  status(): { state: StreamState; lastMessageAt: number | null; downSince: number | null };
  close(): Promise<void>;
}

/** Lo único que el resto del bot ve de Binance. Solo lectura. */
export interface ExchangeAdapter {
  /** Falla (nombrando el par) si no existe, no está en TRADING o no es un perpetuo en USDT. */
  getExchangeInfo(symbols: readonly string[]): Promise<Map<string, SymbolFilters>>;
  /** Solo velas cerradas, en orden ascendente. */
  getKlines(symbol: string, interval: Interval, opts: { startTime?: number; limit: number }): Promise<Candle[]>;
  getFunding(symbols: readonly string[]): Promise<Map<string, Funding>>;
  /** Funding histórico en orden ascendente; `startTime` y `endTime` inclusivos (ms UTC), `limit` máximo 1000. Se pagina subiendo `startTime`. */
  getFundingRateHistory(symbol: string, opts: { startTime: number; endTime: number; limit: number }): Promise<FundingRateRow[]>;
  subscribeKlines(series: readonly SeriesKey[], handlers: KlineHandlers): KlineSubscription;
}

/** Logger que usan los módulos de exchange (un `pino.Logger` cumple). */
export type ExchangeLogger = Pick<Logger, 'info' | 'warn' | 'error'>;
