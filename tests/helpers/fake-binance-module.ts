// Reemplazo de src/exchange/index.ts para probar src/index.ts como subproceso sin red: devuelve el adaptador falso
// con historial para cada serie. Escribe FAKE_WS_CLOSED al cerrar la suscripción. Con FAKE_BINANCE_FAIL=1 el REST falla.
import type { MarketConfig } from '../../src/config/market.js';
import { createServerClock } from '../../src/exchange/clock.js';
import { INTERVAL_MS, type ExchangeAdapter, type ExchangeLogger } from '../../src/exchange/types.js';
import { createFakeExchange, makeCandles } from './fake-exchange.js';

export function createBinanceAdapter(
  config: MarketConfig,
  logger?: ExchangeLogger,
): ExchangeAdapter & { clock: { sync(): Promise<number>; offsetMs: number } } {
  const exchange = createFakeExchange();
  for (const symbol of config.symbols) {
    for (const interval of config.intervals) {
      const step = INTERVAL_MS[interval];
      const first = Math.floor(Date.now() / step) * step - config.historyCandles * step;
      exchange.setRest({ symbol, interval }, makeCandles({ symbol, interval }, first, config.historyCandles));
    }
  }
  if (process.env.FAKE_BINANCE_FAIL === '1') exchange.failKlines(1);
  const subscribe = exchange.subscribeKlines.bind(exchange);
  exchange.subscribeKlines = (series, handlers) => {
    const subscription = subscribe(series, handlers);
    return {
      ...subscription,
      close: async () => {
        await subscription.close();
        process.stdout.write('FAKE_WS_CLOSED\n');
      },
    };
  };
  if (process.env.FAKE_BINANCE_TIME_FAIL === '1' && logger !== undefined) {
    // Reloj real del bot con un /time que siempre falla (red caída): el arranque tiene que seguir con offset 0.
    const clock = createServerClock(() => Promise.reject(new Error('fallo de prueba de /time')), {
      logger,
      skewWarnMs: config.clockSkewWarnMs,
      maxRttMs: config.clockMaxRttMs,
      maxAttempts: config.restMaxRetries + 1,
      retryDelayMs: () => 1,
    });
    return Object.assign(exchange, { clock });
  }
  return Object.assign(exchange, { clock: { sync: () => Promise.resolve(0), offsetMs: 0 } });
}
