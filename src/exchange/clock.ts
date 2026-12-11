// Reloj del servidor de Binance: mide la diferencia con el reloj local y da la hora corregida.
// Es el único lugar que lee el reloj del sistema; el resto del código pide la hora a este reloj.
import type { ExchangeLogger } from './types.js';

/** Reloj corregido con la hora del servidor. */
export interface ServerClock {
  /** Hora actual del servidor estimada, en ms UTC. */
  now(): number;
  /** Mide la diferencia con el servidor (`GET /fapi/v1/time`). Devuelve la diferencia en ms. */
  sync(): Promise<number>;
  /** Servidor menos local, en ms (positivo = el reloj local está atrasado). */
  readonly offsetMs: number;
  /** Si ya hubo al menos una medición válida. Antes de eso la hora corregida es solo el reloj local, sin corregir. */
  readonly measured: boolean;
}

/** Espera `ms` milisegundos. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Opciones del reloj. */
export interface ServerClockOptions {
  logger: ExchangeLogger;
  skewWarnMs: number;
  /** Una medición cuyo pedido tardó más que esto (ms) se descarta: el punto medio ya no es confiable. Por defecto no se descarta ninguna. */
  maxRttMs?: number;
  /** Mediciones que se intentan antes de rendirse y conservar la diferencia anterior. Por defecto 1. */
  maxAttempts?: number;
  systemNow?: () => number;
  /** Se espera antes de cada medición y antes de tomar `t0` (por ejemplo, un ban vigente), para que la espera no entre en `t1 - t0`. */
  beforeMeasure?: () => Promise<void>;
  /** Espera (ms) tras el intento fallido número `attempt` (0, 1...). Por defecto no espera. */
  retryDelayMs?: (attempt: number) => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Crea el reloj. La diferencia es `serverTime - (t0 + t1) / 2`, con `t0` y `t1` la hora local antes y
 * después del pedido. `fetchServerTime` tiene que ser un pedido directo: sin esperas de peso ni reintentos,
 * porque ese tiempo quedaría dentro de `t1 - t0` y movería la diferencia. Si el pedido tarda más de `maxRttMs`
 * se descarta y se repite; si el pedido falla (red, ban) cuenta como intento fallido y se sigue con el siguiente,
 * tras `retryDelayMs`. Si ninguna medición sirve, `sync()` no falla: conserva la diferencia anterior y deja un
 * warn (`clock_sync_failed` si hubo errores, `clock_sync_rejected` si solo hubo descartes por RTT).
 * Si la diferencia supera `skewWarnMs` deja un log `clock_skew` (warn) y sigue, sin fallar.
 */
export function createServerClock(fetchServerTime: () => Promise<number>, opts: ServerClockOptions): ServerClock {
  const systemNow = opts.systemNow ?? Date.now;
  const maxRttMs = opts.maxRttMs ?? Number.POSITIVE_INFINITY;
  const maxAttempts = opts.maxAttempts ?? 1;
  const wait = opts.sleep ?? sleep;
  let offsetMs = 0;
  let measured = false;
  return {
    // Entero: el offset medido puede terminar en .5 (promedio de t0 y t1) y Binance rechaza `startTime`/`endTime` con decimales.
    now: () => Math.floor(systemNow() + offsetMs),
    async sync() {
      let lastError: unknown;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        await opts.beforeMeasure?.();
        const t0 = systemNow();
        try {
          const serverTime = await fetchServerTime();
          const t1 = systemNow();
          if (t1 - t0 > maxRttMs) continue;
          offsetMs = serverTime - (t0 + t1) / 2;
          measured = true;
          if (Math.abs(offsetMs) > opts.skewWarnMs) {
            opts.logger.warn({ offsetMs, skewWarnMs: opts.skewWarnMs }, 'clock_skew');
          }
          return offsetMs;
        } catch (error) {
          lastError = error;
          if (attempt + 1 < maxAttempts) await wait(opts.retryDelayMs?.(attempt) ?? 0);
        }
      }
      if (lastError === undefined) {
        opts.logger.warn({ attempts: maxAttempts, maxRttMs, offsetMs }, 'clock_sync_rejected');
      } else {
        const error = lastError instanceof Error ? lastError.message : 'error desconocido';
        opts.logger.warn({ attempts: maxAttempts, offsetMs, error }, 'clock_sync_failed');
      }
      return offsetMs;
    },
    get offsetMs() {
      return offsetMs;
    },
    get measured() {
      return measured;
    },
  };
}
