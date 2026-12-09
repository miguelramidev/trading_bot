// Control de peso del REST de Binance: frena antes de pasar el límite por minuto y respeta los 429 y 418.
import { sleep } from './clock.js';
import type { ExchangeLogger } from './types.js';

const MINUTE_MS = 60_000;

/** Puerta de entrada de los pedidos REST. */
export interface WeightGate {
  /** Reserva `cost` de peso; espera si se pasaría del umbral del minuto o si hay una prohibición vigente. */
  acquire(cost: number): Promise<void>;
  /** Registra el peso usado en el minuto que informa Binance (`X-MBX-USED-WEIGHT-1m`). */
  update(usedWeight: number): void;
  /** Ningún pedido sale hasta que pase `retryAfterMs` (o `rateLimitFallbackMs` si no se conoce). */
  ban(status: number, retryAfterMs?: number): void;
  /** Cambia el límite por minuto (cuando exchangeInfo informa otro valor). */
  setLimit(weightLimit1m: number): void;
}

/** Dependencias del control de peso. `now` es la hora del servidor. */
export interface WeightGateOptions {
  now: () => number;
  logger: ExchangeLogger;
  weightLimit1m: number;
  weightSoftRatio: number;
  rateLimitFallbackMs: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Crea el control de peso. El minuto se mide con la hora del servidor, como lo hace Binance. */
export function createWeightGate(opts: WeightGateOptions): WeightGate {
  const wait = opts.sleep ?? sleep;
  let limit = opts.weightLimit1m;
  let used = 0;
  let windowStart = Math.floor(opts.now() / MINUTE_MS) * MINUTE_MS;
  let bannedUntil = 0;

  function rollWindow(): void {
    const start = Math.floor(opts.now() / MINUTE_MS) * MINUTE_MS;
    if (start !== windowStart) {
      windowStart = start;
      used = 0;
    }
  }

  return {
    async acquire(cost) {
      for (;;) {
        const banWait = bannedUntil - opts.now();
        if (banWait > 0) {
          await wait(banWait);
          continue;
        }
        rollWindow();
        const threshold = opts.weightSoftRatio * limit;
        // used > 0: un pedido más caro que el umbral entero igual sale, en un minuto vacío.
        if (used > 0 && used + cost > threshold) {
          const waitMs = windowStart + MINUTE_MS - opts.now();
          opts.logger.warn({ used, cost, threshold, waitMs }, 'rate_limit_throttle');
          await wait(waitMs);
          continue;
        }
        used += cost;
        return;
      }
    },
    update(usedWeight) {
      rollWindow();
      used = usedWeight;
    },
    ban(status, retryAfterMs) {
      const waitMs = retryAfterMs ?? opts.rateLimitFallbackMs;
      bannedUntil = Math.max(bannedUntil, opts.now() + waitMs); // un ban más corto no acorta uno vigente
      opts.logger.error({ status, waitMs, until: bannedUntil }, 'rate_limited');
    },
    setLimit(weightLimit1m) {
      limit = weightLimit1m;
    },
  };
}
