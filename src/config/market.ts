// Parámetros de la conexión a Binance y de las velas en memoria (TB-5), validados con Zod.
import { z } from 'zod';
import { INTERVALS, type Interval } from '../exchange/types.js';

/** Temporalidades que admite el modo en vivo: todas menos `5m`, que es solo para el histórico de `candles:sync` (TB-41). */
const LIVE_INTERVALS = INTERVALS.filter((interval): interval is Exclude<Interval, '5m'> => interval !== '5m');

const positiveInt = z.number().int().positive();

/** Parámetros del mercado. Los valores son iniciales; los tiempos se ajustan con lo que muestren los logs. */
export const marketConfigSchema = z
  .strictObject({
    /** Pares a seguir (los de TB-4). Únicos, con el formato `^[A-Z0-9]+USDT$`. */
    symbols: z
      .array(z.string().regex(/^[A-Z0-9]+USDT$/))
      .min(1)
      .default(['SOLUSDT', 'XRPUSDT', 'BNBUSDT', 'NEARUSDT', 'AAVEUSDT']),
    /** Temporalidades en vivo; no vacía y sin repetidos. El DCA necesita la tendencia diaria, así que el modo papel sigue 1h, 4h y 1d. */
    intervals: z.array(z.enum(LIVE_INTERVALS)).min(1).default(['1h', '4h', '1d']),
    /** Velas por serie al arrancar y tope en memoria (Binance entrega hasta 1500 por pedido). */
    historyCandles: positiveInt.max(1500).default(1000),
    /** Base del REST de Binance. */
    restBaseUrl: z
      .url()
      .regex(/^https?:\/\//)
      .default('https://fapi.binance.com'),
    /** Websocket combinado. Ruta `/market` (las viejas ya no funcionan); los tests la apuntan a un servidor local. */
    wsBaseUrl: z
      .string()
      .regex(/^wss?:\/\/\S+$/)
      .default('wss://fstream.binance.com/market/stream'),
    /** Timeout de cada pedido REST, en ms. */
    restTimeoutMs: positiveInt.default(10_000),
    /** Reintentos ante red, timeout o 5xx. */
    restMaxRetries: z.number().int().nonnegative().default(3),
    /** Espera base del backoff del websocket, del relleno y de los reintentos REST, en ms. */
    reconnectBaseMs: positiveInt.default(1_000),
    /** Espera máxima del backoff, en ms. */
    reconnectMaxMs: positiveInt.default(60_000),
    /** Sin mensajes durante este tiempo (ms), la conexión se da por muerta. */
    staleAfterMs: positiveInt.default(120_000),
    /** Datos caídos durante este tiempo (ms): se registra `market_data_stalled`. */
    stalledWarnMs: positiveInt.default(300_000),
    /** Límite de peso por minuto de Binance. Si exchangeInfo dice otro valor, se avisa y se usa el de Binance. */
    weightLimit1m: positiveInt.default(2_400),
    /** Fracción del límite a partir de la cual se frena (0.6 = 60 %). */
    weightSoftRatio: z.number().positive().max(1).default(0.6),
    /** Espera (ms) ante un 429 o un 418 cuando no se conoce el `Retry-After`. */
    rateLimitFallbackMs: positiveInt.default(60_000),
    /** Diferencia de reloj con el servidor (ms) a partir de la cual se registra un aviso. */
    clockSkewWarnMs: positiveInt.default(1_000),
    /** Una medición de reloj cuyo pedido tardó más que esto (ms) se descarta y se repite (hasta `restMaxRetries`). */
    clockMaxRttMs: positiveInt.default(2_000),
    /** Cada cuánto se vuelven a pedir los filtros de los pares y se resincroniza el reloj, en ms (24 h). */
    exchangeInfoRefreshMs: positiveInt.default(86_400_000),
  })
  .refine((c) => new Set(c.symbols).size === c.symbols.length, {
    message: 'symbols no puede tener pares repetidos',
    path: ['symbols'],
  })
  .refine((c) => new Set(c.intervals).size === c.intervals.length, {
    message: 'intervals no puede tener temporalidades repetidas',
    path: ['intervals'],
  })
  .refine((c) => c.reconnectBaseMs <= c.reconnectMaxMs, {
    message: 'reconnectBaseMs no puede ser mayor que reconnectMaxMs',
    path: ['reconnectBaseMs'],
  });

/** Configuración del mercado ya validada. */
export type MarketConfig = z.infer<typeof marketConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultMarketConfig: MarketConfig = marketConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parseMarketConfig(source: Record<string, unknown> = {}): MarketConfig {
  const result = marketConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración de mercado inválida:\n${problems}`);
  }
  return result.data;
}
