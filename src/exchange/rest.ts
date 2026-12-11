// REST de Binance (solo lectura): hora del servidor, exchangeInfo, klines, premiumIndex y funding histórico.
// Envuelve el SDK oficial; valida cada respuesta con Zod, controla el peso y reintenta solo fallas transitorias.
import {
  DerivativesTradingUsdsFutures,
  DerivativesTradingUsdsFuturesRestAPI,
  NetworkError,
  RateLimitBanError,
  ServerError,
  TooManyRequestsError,
} from '@binance/derivatives-trading-usds-futures';
import { z } from 'zod';
import type { MarketConfig } from '../config/market.js';
import { sleep, type ServerClock } from './clock.js';
import { INTERVAL_MS, type Candle, type ExchangeLogger, type Funding, type FundingRateRow, type Interval, type SymbolFilters } from './types.js';
import type { WeightGate } from './weight-gate.js';

/**
 * Los cinco métodos de lectura del SDK que usa el bot. Un endpoint TRADE ni siquiera compila:
 * (regla 1 del CLAUDE.md: el bot no opera).
 */
export type BinanceReadClient = Pick<
  DerivativesTradingUsdsFutures['restAPI'],
  'checkServerTime' | 'exchangeInformation' | 'klineCandlestickData' | 'markPrice' | 'getFundingRateHistory'
>;

/**
 * Crea el cliente del SDK sin API key ni secret (datos públicos), con el timeout de la configuración y
 * con los reintentos del SDK en 0: el único control de reintentos es el de este archivo.
 */
export function createBinanceReadClient(config: Pick<MarketConfig, 'restBaseUrl' | 'restTimeoutMs'>): BinanceReadClient {
  // apiKey vacía: la clase de configuración del SDK la exige en el tipo; no se usa en datos públicos.
  const sdk = new DerivativesTradingUsdsFutures({
    configurationRestAPI: { apiKey: '', basePath: config.restBaseUrl, timeout: config.restTimeoutMs, retries: 0 },
  });
  return sdk.restAPI;
}

const SDK_INTERVAL: Record<Interval, DerivativesTradingUsdsFuturesRestAPI.KlineCandlestickDataIntervalEnum> = {
  '5m': DerivativesTradingUsdsFuturesRestAPI.KlineCandlestickDataIntervalEnum.INTERVAL_5m,
  '15m': DerivativesTradingUsdsFuturesRestAPI.KlineCandlestickDataIntervalEnum.INTERVAL_15m,
  '1h': DerivativesTradingUsdsFuturesRestAPI.KlineCandlestickDataIntervalEnum.INTERVAL_1h,
  '4h': DerivativesTradingUsdsFuturesRestAPI.KlineCandlestickDataIntervalEnum.INTERVAL_4h,
  '1d': DerivativesTradingUsdsFuturesRestAPI.KlineCandlestickDataIntervalEnum.INTERVAL_1d,
};

/** Cliente REST ya validado y tipado. */
export interface BinanceRest {
  getServerTime(): Promise<number>;
  /** Hora del servidor con un pedido directo: sin esperas de peso, sin reintentos. Es el que usa el reloj. */
  getServerTimeRaw(): Promise<number>;
  /** Espera a que la puerta de peso deje salir un pedido (ban vigente o umbral de peso del minuto) sin gastar peso. El reloj lo llama antes de cada medición. */
  waitForGate(): Promise<void>;
  getExchangeInfo(symbols: readonly string[]): Promise<Map<string, SymbolFilters>>;
  getKlines(symbol: string, interval: Interval, opts: { startTime?: number; limit: number }): Promise<Candle[]>;
  getFunding(symbols: readonly string[]): Promise<Map<string, Funding>>;
  /** Funding histórico (`GET /fapi/v1/fundingRate`, público), ascendente. `startTime` y `endTime` inclusivos; `limit` máximo 1000. */
  getFundingRateHistory(symbol: string, opts: { startTime: number; endTime: number; limit: number }): Promise<FundingRateRow[]>;
}

/** Dependencias del cliente REST. */
export interface BinanceRestOptions {
  client: BinanceReadClient;
  clock: ServerClock;
  gate: WeightGate;
  logger: ExchangeLogger;
  config: Pick<MarketConfig, 'restMaxRetries' | 'reconnectBaseMs' | 'reconnectMaxMs' | 'weightLimit1m' | 'rateLimitFallbackMs' | 'clockMaxRttMs'>;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

/**
 * Espera antes del intento `attempt` (0, 1, 2...): `min(max, base * 2^attempt)` con variación aleatoria
 * en [50 %, 100 %]. Lo usan los reintentos REST y, en la parte 2, la reconexión del websocket.
 */
export function backoffDelay(attempt: number, baseMs: number, maxMs: number, random: () => number = Math.random): number {
  return Math.min(maxMs, baseMs * 2 ** attempt) * (0.5 + random() / 2);
}

/** Peso oficial de klines según `limit` (docs de Binance). */
function klinesWeight(limit: number): number {
  if (limit < 100) return 1;
  if (limit < 500) return 2;
  if (limit <= 1000) return 5;
  return 10;
}
const WEIGHT_SERVER_TIME = 1;
const WEIGHT_EXCHANGE_INFO = 1;
const WEIGHT_PREMIUM_INDEX_ALL = 10;
// Binance limita fundingRate aparte (500 pedidos/5 min; 100 con limit > 200), fuera del peso por minuto: se cuenta 1.
const WEIGHT_FUNDING_HISTORY = 1;

const decimal = z
  .string()
  .regex(/^-?\d+(\.\d+)?$/)
  .transform(Number);

const serverTimeSchema = z.object({ serverTime: z.number() });

const exchangeInfoShellSchema = z.object({
  rateLimits: z
    .array(
      z.object({
        rateLimitType: z.string(),
        interval: z.string(),
        intervalNum: z.number(),
        limit: z.number(),
      }),
    )
    .optional(),
  symbols: z.array(z.looseObject({ symbol: z.string() })),
});

const symbolInfoSchema = z.object({
  symbol: z.string(),
  status: z.string(),
  contractType: z.string(),
  quoteAsset: z.string(),
  filters: z.array(
    z.looseObject({
      filterType: z.string(),
      tickSize: z.string().optional(),
      stepSize: z.string().optional(),
      minQty: z.string().optional(),
      notional: z.string().optional(),
    }),
  ),
});

const klineRowSchema = z
  .tuple([
    z.number(), // openTime
    decimal, // open
    decimal, // high
    decimal, // low
    decimal, // close
    decimal, // volume
    z.number(), // closeTime
    decimal, // quoteVolume
    z.number(), // trades
  ])
  .rest(z.unknown());

const premiumShellSchema = z.array(z.looseObject({ symbol: z.string() }));

/** Largo máximo del recorte del cuerpo que se incluye en el error de un parseo (los datos de mercado son públicos). */
const BODY_EXCERPT_CHARS = 300;

/**
 * Valida el cuerpo de un endpoint; si no cumple, el error nombra el endpoint y un recorte del cuerpo recibido
 * (por ejemplo `{code,msg}` de Binance), no solo el ZodError sin contexto.
 */
function parseBody<S extends z.ZodType>(endpoint: string, schema: S, data: unknown, sent?: object): z.output<S> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const excerpt = (JSON.stringify(data) ?? String(data)).slice(0, BODY_EXCERPT_CHARS);
  throw new Error(`Binance ${endpoint}: respuesta inesperada (${result.error.issues[0]?.message ?? 'inválida'}). Cuerpo: ${excerpt}${sent === undefined ? '' : `. Parámetros: ${JSON.stringify(sent)}`}`, {
    cause: result.error,
  });
}
const premiumSchema = z.object({
  symbol: z.string(),
  markPrice: decimal,
  lastFundingRate: decimal,
  nextFundingTime: z.number(),
  time: z.number(),
});

const fundingRateRowSchema = z.object({
  symbol: z.string(),
  fundingTime: z.number(),
  fundingRate: decimal,
  // Las filas viejas traen markPrice "": es null, nunca 0.
  markPrice: z.union([z.literal('').transform(() => null), decimal]),
});

/** Decimales de un texto de Binance: "0.0010" da 3, "1" y "1.000" dan 0. */
function decimalsOf(text: string): number {
  const fraction = text.split('.')[1]?.replace(/0+$/, '') ?? '';
  return fraction.length;
}

function parseSymbolFilters(raw: unknown, symbol: string): SymbolFilters {
  const info = symbolInfoSchema.parse(raw);
  if (info.status !== 'TRADING' || info.contractType !== 'PERPETUAL' || info.quoteAsset !== 'USDT') {
    throw new Error(
      `${symbol}: no es un perpetuo en USDT en TRADING (status ${info.status}, tipo ${info.contractType}, quote ${info.quoteAsset})`,
    );
  }
  const find = (type: string) => info.filters.find((f) => f.filterType === type);
  const tickSize = find('PRICE_FILTER')?.tickSize;
  const lot = find('LOT_SIZE');
  const notional = find('MIN_NOTIONAL')?.notional;
  if (tickSize === undefined || lot?.stepSize === undefined || lot.minQty === undefined || notional === undefined) {
    throw new Error(`${symbol}: faltan filtros PRICE_FILTER, LOT_SIZE o MIN_NOTIONAL en exchangeInfo`);
  }
  const tick = decimal.safeParse(tickSize);
  const step = decimal.safeParse(lot.stepSize);
  const minQty = decimal.safeParse(lot.minQty);
  const minNotional = decimal.safeParse(notional);
  if (!tick.success || !step.success || !minQty.success || !minNotional.success) {
    throw new Error(`${symbol}: tickSize, stepSize, minQty o notional no son números en exchangeInfo`);
  }
  if (tick.data <= 0 || step.data <= 0) {
    throw new Error(`${symbol}: tickSize y stepSize tienen que ser mayores que cero`);
  }
  return {
    symbol,
    tickSize: tick.data,
    tickDecimals: decimalsOf(tickSize),
    stepSize: step.data,
    stepDecimals: decimalsOf(lot.stepSize),
    minQty: minQty.data,
    minNotional: minNotional.data,
  };
}

function banStatusOf(error: unknown): 429 | 418 | null {
  if (error instanceof TooManyRequestsError) return 429;
  if (error instanceof RateLimitBanError) return 418;
  return null;
}

function isTransient(error: unknown): boolean {
  return error instanceof NetworkError || error instanceof ServerError;
}

/** Crea el cliente REST: cada pedido pasa por el control de peso y los transitorios se reintentan con tope. */
export function createBinanceRest(opts: BinanceRestOptions): BinanceRest {
  const { client, clock, gate, logger, config } = opts;
  const wait = opts.sleep ?? sleep;
  const random = opts.random ?? Math.random;

  /** Pide, informa el peso usado a la puerta y devuelve los datos. */
  async function attemptOnce<T>(cost: number, send: () => Promise<RestResponse<T>>): Promise<T> {
    await gate.acquire(cost);
    const response = await send();
    const used = usedWeight1m(response);
    if (used !== undefined) gate.update(used);
    return response.data();
  }

  /**
   * Cuándo termina un baneo según el mensaje del SDK ("banned until <ms>"), como espera desde ahora.
   * Si el plazo ya parece pasado (reloj del bot adelantado), usa `rateLimitFallbackMs`: nunca hay un reintento sin espera.
   */
  function banWaitMs(error: unknown): number | undefined {
    const until = /banned until (\d+)/.exec(errorMessage(error))?.[1];
    if (until === undefined) return undefined;
    const waitMs = Number(until) - clock.now();
    return waitMs > 0 ? waitMs : config.rateLimitFallbackMs;
  }

  /** Registra en la puerta el 429 o 418 de `error`, si lo es. Devuelve si lo era. */
  function registerBan(error: unknown): boolean {
    const banStatus = banStatusOf(error);
    if (banStatus === null) return false;
    gate.ban(banStatus, banWaitMs(error));
    return true;
  }

  /**
   * Un 429 o 418 espera el baneo y reintenta sin tope (nunca cierra el proceso); el próximo `acquire` espera el plazo.
   * Red, timeout y 5xx se reintentan hasta `restMaxRetries`; el resto falla enseguida.
   */
  async function call<T>(name: string, cost: number, send: () => Promise<RestResponse<T>>): Promise<T> {
    let retries = 0;
    for (;;) {
      try {
        return await attemptOnce(cost, send);
      } catch (error) {
        if (registerBan(error)) continue;
        if (!isTransient(error) || retries >= config.restMaxRetries) {
          throw new Error(`Binance ${name} falló: ${errorMessage(error)}`, { cause: error });
        }
        const delayMs = backoffDelay(retries, config.reconnectBaseMs, config.reconnectMaxMs, random);
        retries += 1;
        logger.warn({ endpoint: name, attempt: retries, delayMs, error: errorMessage(error) }, 'rest_retry');
        await wait(delayMs);
      }
    }
  }

  return {
    async getServerTime() {
      const data = await call('time', WEIGHT_SERVER_TIME, () => client.checkServerTime());
      return serverTimeSchema.parse(data).serverTime;
    },

    waitForGate: () => gate.acquire(0),

    async getServerTimeRaw() {
      let response;
      try {
        response = await client.checkServerTime();
      } catch (error) {
        registerBan(error);
        throw error;
      }
      const used = usedWeight1m(response);
      if (used !== undefined) gate.update(used);
      return serverTimeSchema.parse(await response.data()).serverTime;
    },

    async getExchangeInfo(symbols) {
      const data = await call('exchangeInfo', WEIGHT_EXCHANGE_INFO, () => client.exchangeInformation());
      const shell = exchangeInfoShellSchema.parse(data);
      const binanceLimit = shell.rateLimits?.find(
        (r) => r.rateLimitType === 'REQUEST_WEIGHT' && r.interval === 'MINUTE' && r.intervalNum === 1,
      )?.limit;
      if (binanceLimit !== undefined && binanceLimit !== config.weightLimit1m) {
        logger.warn({ configured: config.weightLimit1m, binance: binanceLimit }, 'weight_limit_differs');
        gate.setLimit(binanceLimit);
      }
      const result = new Map<string, SymbolFilters>();
      for (const symbol of symbols) {
        const raw = shell.symbols.find((s) => s.symbol === symbol);
        if (raw === undefined) throw new Error(`${symbol}: no existe en exchangeInfo`);
        result.set(symbol, parseSymbolFilters(raw, symbol));
      }
      return result;
    },

    async getKlines(symbol, interval, { startTime, limit }) {
      const data = await call(`klines ${symbol} ${interval}`, klinesWeight(limit), () =>
        client.klineCandlestickData({ symbol, interval: SDK_INTERVAL[interval], startTime, limit }),
      );
      const rows = parseBody(`klines ${symbol} ${interval}`, z.array(klineRowSchema), data, { symbol, interval, startTime, limit });
      // Margen de la regla 4: una medición del reloj aceptada puede errar hasta `clockMaxRttMs / 2`.
      const now = clock.now();
      // Sin una medición válida el reloj es el local, sin corregir: no se puede confiar en el margen, así que la fila más
      // nueva (la que puede estar abierta) se descarta siempre. Se pierde a lo sumo una vela cerrada; llega por ws o relleno.
      const candidates = clock.measured ? rows : rows.slice(0, -1);
      return candidates
        .map(
          ([openTime, open, high, low, close, volume, closeTime, quoteVolume, trades]): Candle => ({
            symbol,
            interval,
            openTime,
            closeTime,
            open,
            high,
            low,
            close,
            volume,
            quoteVolume,
            trades,
          }),
        )
        .filter((candle) => candle.closeTime < now && candle.openTime + INTERVAL_MS[interval] + config.clockMaxRttMs / 2 <= now);
    },

    async getFunding(symbols) {
      const data = await call('premiumIndex', WEIGHT_PREMIUM_INDEX_ALL, () => client.markPrice());
      // premiumIndex devuelve un objeto si se pasa `symbol` y un arreglo si no: se normaliza a arreglo.
      const shell = parseBody('premiumIndex', premiumShellSchema, Array.isArray(data) ? data : [data]);
      const result = new Map<string, Funding>();
      for (const symbol of symbols) {
        const raw = shell.find((s) => s.symbol === symbol);
        if (raw === undefined) throw new Error(`${symbol}: no aparece en premiumIndex`);
        result.set(symbol, premiumSchema.parse(raw));
      }
      return result;
    },

    async getFundingRateHistory(symbol, { startTime, endTime, limit }) {
      const data = await call(`fundingRate ${symbol}`, WEIGHT_FUNDING_HISTORY, () =>
        client.getFundingRateHistory({ symbol, startTime, endTime, limit }),
      );
      return parseBody(`fundingRate ${symbol}`, z.array(fundingRateRowSchema), data, { symbol, startTime, endTime, limit });
    },
  };
}

/** Respuesta del SDK, en lo que usa este archivo. */
interface RestResponse<T> {
  data: () => Promise<T>;
  headers: Record<string, string>;
  rateLimits?: { rateLimitType: string; interval: string; intervalNum: number; count: number }[];
}

/** Peso usado en el último minuto, de `rateLimits` o de la cabecera `X-MBX-USED-WEIGHT-1m`. */
function usedWeight1m(response: RestResponse<unknown>): number | undefined {
  const fromLimits = response.rateLimits?.find(
    (r) => r.rateLimitType === 'REQUEST_WEIGHT' && r.interval === 'MINUTE' && r.intervalNum === 1,
  )?.count;
  if (fromLimits !== undefined && Number.isFinite(fromLimits)) return fromLimits;
  const header = Number.parseInt(response.headers['x-mbx-used-weight-1m'] ?? '', 10);
  return Number.isFinite(header) ? header : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
