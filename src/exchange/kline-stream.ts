// Websocket de velas de Binance con reconexión: URL combinada, validación de cada mensaje y detección de conexión muerta.
// Solo entrega velas cerradas (`k.x === true`) y no manda mensajes salientes; el ping/pong lo responde `ws`.
import { WebSocket, type RawData } from 'ws';
import { z } from 'zod';
import type { MarketConfig } from '../config/market.js';
import { backoffDelay } from './rest.js';
import { INTERVALS, type Candle, type ExchangeLogger, type KlineHandlers, type KlineSubscription, type SeriesKey, type StreamState } from './types.js';

/** Parámetros de la configuración que usa el websocket. */
export type KlineStreamConfig = Pick<MarketConfig, 'wsBaseUrl' | 'staleAfterMs' | 'reconnectBaseMs' | 'reconnectMaxMs'>;

/** Dependencias del websocket. `now` es el reloj corregido del servidor. */
export interface KlineStreamOptions {
  series: readonly SeriesKey[];
  handlers: KlineHandlers;
  config: KlineStreamConfig;
  logger: ExchangeLogger;
  now: () => number;
  random?: () => number;
}

/** Como mucho un log `ws_message_invalid` por este tiempo. */
const INVALID_LOG_EVERY_MS = 60_000;

/**
 * Espera antes de la reconexión número `attempt` (0, 1, 2...): `min(max, base * 2^attempt)` con variación
 * aleatoria en [50 %, 100 %]. Función pura: el azar se inyecta.
 */
export function reconnectDelay(
  attempt: number,
  config: Pick<MarketConfig, 'reconnectBaseMs' | 'reconnectMaxMs'>,
  random: () => number = Math.random,
): number {
  return backoffDelay(attempt, config.reconnectBaseMs, config.reconnectMaxMs, random);
}

const decimal = z
  .string()
  .regex(/^-?\d+(\.\d+)?$/)
  .transform(Number);

const klineMessageSchema = z.object({
  stream: z.string(),
  data: z.object({
    e: z.literal('kline'),
    k: z.object({
      t: z.number(),
      T: z.number(),
      s: z.string(),
      i: z.enum(INTERVALS),
      o: decimal,
      c: decimal,
      h: decimal,
      l: decimal,
      v: decimal,
      n: z.number(),
      x: z.boolean(),
      q: decimal,
    }),
  }),
});

/** Convierte el mensaje crudo de `ws` (Buffer, trozos o ArrayBuffer) a texto. */
function rawToString(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString();
  if (Array.isArray(data)) return Buffer.concat(data).toString();
  return Buffer.from(data).toString();
}

/** Nombre del stream de Binance de una serie: `solusdt@kline_1h`. */
function streamName({ symbol, interval }: SeriesKey): string {
  return `${symbol.toLowerCase()}@kline_${interval}`;
}

type ParsedMessage = { kind: 'closed'; candle: Candle } | { kind: 'open' } | { kind: 'invalid'; reason: string };

/** Valida un mensaje crudo. Uno de otro stream o mal formado es `invalid`; una vela en curso es `open`. */
function parseMessage(raw: string, expected: ReadonlySet<string>): ParsedMessage {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { kind: 'invalid', reason: 'JSON inválido' };
  }
  const parsed = klineMessageSchema.safeParse(json);
  if (!parsed.success) return { kind: 'invalid', reason: parsed.error.issues[0]?.message ?? 'formato inesperado' };
  const { stream, data } = parsed.data;
  const k = data.k;
  if (!expected.has(stream) || stream !== streamName({ symbol: k.s, interval: k.i })) {
    return { kind: 'invalid', reason: `stream inesperado: ${stream}` };
  }
  if (!k.x) return { kind: 'open' };
  return {
    kind: 'closed',
    candle: {
      symbol: k.s,
      interval: k.i,
      openTime: k.t,
      closeTime: k.T,
      open: k.o,
      high: k.h,
      low: k.l,
      close: k.c,
      volume: k.v,
      quoteVolume: k.q,
      trades: k.n,
    },
  };
}

/** Abre el websocket y lo mantiene vivo: reconecta con backoff hasta que se llame a `close()`. */
export function createKlineStream(opts: KlineStreamOptions): KlineSubscription {
  const { handlers, config, logger, now } = opts;
  const random = opts.random ?? Math.random;
  const names = opts.series.map(streamName);
  const expected = new Set(names);
  const url = `${config.wsBaseUrl}?streams=${names.join('/')}`;

  let socket: WebSocket | null = null;
  let state: StreamState = 'connecting';
  let lastMessageAt: number | null = null;
  let downSince: number | null = null;
  let attempts = 0;
  let connects = 0;
  let closed = false;
  // true desde que se avisó la caída (`onDown`) hasta que el socket vuelve a abrir: separa "caída" de "intento fallido".
  let downReported = false;
  // true desde que el socket abre hasta el primer mensaje válido: recién ahí hay datos fluyendo y se llama a `onOpen`.
  let awaitingFirstMessage = false;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let staleTimer: NodeJS.Timeout | null = null;
  let lastInvalidLogAt = Number.NEGATIVE_INFINITY;

  function armStaleTimer(current: WebSocket): void {
    if (staleTimer !== null) clearTimeout(staleTimer);
    staleTimer = setTimeout(() => {
      logger.warn({ staleAfterMs: config.staleAfterMs }, 'ws_stale');
      current.terminate();
    }, config.staleAfterMs);
  }

  function clearStaleTimer(): void {
    if (staleTimer !== null) clearTimeout(staleTimer);
    staleTimer = null;
  }

  function handleMessage(current: WebSocket, raw: string): void {
    const message = parseMessage(raw, expected);
    if (message.kind === 'invalid') {
      // No cuenta como actividad: si Binance cambia el formato, la conexión se da por muerta.
      if (now() - lastInvalidLogAt >= INVALID_LOG_EVERY_MS) {
        lastInvalidLogAt = now();
        logger.warn({ reason: message.reason }, 'ws_message_invalid');
      }
      return;
    }
    attempts = 0; // el primer mensaje válido, no el `open`, reinicia el backoff
    downSince = null;
    lastMessageAt = now();
    armStaleTimer(current);
    if (awaitingFirstMessage) {
      awaitingFirstMessage = false;
      downReported = false;
      handlers.onOpen({ reconnect: connects > 1 });
    }
    if (message.kind === 'closed') handlers.onCandle(message.candle);
  }

  function handleDown(current: WebSocket, code: number, reason: string): void {
    if (current !== socket || closed || state === 'down') return;
    clearStaleTimer();
    state = 'down';
    awaitingFirstMessage = false;
    downSince ??= now();
    const nextDelayMs = reconnectDelay(attempts, config, random);
    attempts += 1;
    if (downReported) {
      logger.info({ code, reason, nextDelayMs }, 'ws_reconnect_failed');
    } else {
      downReported = true;
      logger.warn({ code, reason, nextDelayMs }, 'ws_disconnected');
      handlers.onDown(`código ${code}${reason === '' ? '' : `: ${reason}`}`);
    }
    if (reconnectTimer === null) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, nextDelayMs);
    }
  }

  function connect(): void {
    if (closed) return;
    state = 'connecting';
    connects += 1;
    const current = new WebSocket(url);
    socket = current;
    let lastError = '';
    current.on('open', () => {
      if (current !== socket || closed) return;
      state = 'open';
      awaitingFirstMessage = true;
      armStaleTimer(current);
      logger.info({ streams: names.length, reconnect: connects > 1 }, 'ws_connected');
    });
    current.on('message', (data) => {
      if (current === socket && !closed) handleMessage(current, rawToString(data));
    });
    current.on('error', (error) => {
      lastError = error.message;
    });
    current.on('close', (code, reasonBuffer) => {
      handleDown(current, code, reasonBuffer.toString() || lastError);
    });
  }

  connect();

  return {
    status: () => ({ state, lastMessageAt, downSince }),
    close(): Promise<void> {
      closed = true;
      clearStaleTimer();
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      const current = socket;
      if (current === null || current.readyState === WebSocket.CLOSED) return Promise.resolve();
      return new Promise((resolve) => {
        current.once('close', () => resolve());
        current.terminate();
      });
    },
  };
}
