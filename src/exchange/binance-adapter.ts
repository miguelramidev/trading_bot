// Adaptador real de Binance: junta el REST, el reloj, el control de peso y el websocket de velas detrás de ExchangeAdapter.
// Es la única implementación real; los tests del resto del bot usan un adaptador falso.
import type { MarketConfig } from '../config/market.js';
import { createServerClock, type ServerClock } from './clock.js';
import { createKlineStream } from './kline-stream.js';
import { backoffDelay, createBinanceReadClient, createBinanceRest } from './rest.js';
import type { ExchangeAdapter, ExchangeLogger, KlineHandlers, SeriesKey } from './types.js';
import { createWeightGate } from './weight-gate.js';

/** El adaptador más su reloj corregido (el arranque lo sincroniza y lee su diferencia para el log `market_ready`). */
export interface BinanceAdapter extends ExchangeAdapter {
  readonly clock: ServerClock;
}

/** Crea el adaptador de Binance (solo lectura, sin API key) con la configuración del mercado. */
export function createBinanceAdapter(config: MarketConfig, logger: ExchangeLogger): BinanceAdapter {
  // El reloj necesita el REST y el REST necesita el reloj: el reloj llama al REST de forma perezosa
  // y con un pedido directo (sin esperas de peso ni reintentos, que falsearían la medición).
  const clock = createServerClock(() => rest.getServerTimeRaw(), {
    logger,
    skewWarnMs: config.clockSkewWarnMs,
    maxRttMs: config.clockMaxRttMs,
    maxAttempts: config.restMaxRetries + 1,
    beforeMeasure: () => rest.waitForGate(),
    retryDelayMs: (attempt) => backoffDelay(attempt, config.reconnectBaseMs, config.reconnectMaxMs),
  });
  const gate = createWeightGate({
    now: () => clock.now(),
    logger,
    weightLimit1m: config.weightLimit1m,
    weightSoftRatio: config.weightSoftRatio,
    rateLimitFallbackMs: config.rateLimitFallbackMs,
  });
  const rest = createBinanceRest({ client: createBinanceReadClient(config), clock, gate, logger, config });

  /** En cada reconexión el reloj se resincroniza antes de avisar que el socket abrió. */
  function resyncThen(handlers: KlineHandlers): KlineHandlers['onOpen'] {
    return (info) => {
      if (!info.reconnect) {
        handlers.onOpen(info);
        return;
      }
      // `sync()` no rechaza (si no logra medir, el propio reloj registra `clock_sync_failed`).
      void clock.sync().then(() => handlers.onOpen(info));
    };
  }

  return {
    clock,
    getExchangeInfo: (symbols) => rest.getExchangeInfo(symbols),
    getKlines: (symbol, interval, opts) => rest.getKlines(symbol, interval, opts),
    getFunding: (symbols) => rest.getFunding(symbols),
    getFundingRateHistory: (symbol, opts) => rest.getFundingRateHistory(symbol, opts),
    subscribeKlines(series: readonly SeriesKey[], handlers: KlineHandlers) {
      return createKlineStream({
        series,
        handlers: { ...handlers, onOpen: resyncThen(handlers) },
        config,
        logger,
        now: () => clock.now(),
      });
    },
  };
}
