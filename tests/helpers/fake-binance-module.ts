// Reemplazo de `createBinanceAdapter` para probar `runMain` sin red: devuelve el adaptador falso con historial para cada serie.
// Con FAKE_BINANCE_FAIL=1 el REST falla; con FAKE_BINANCE_TIME_FAIL=1 el /time falla siempre (reloj real del bot).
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
