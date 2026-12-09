// CLI de `pnpm candles:sync`: lee los argumentos, abre la caché local, descarga las velas que faltan con el adaptador real
// de Binance (solo datos de mercado, sin key) y termina en 0; con un argumento inválido o una falla, imprime el motivo y termina en 1.
import { pino } from 'pino';
import { defaultCandleCacheConfig } from '../config/candle-cache.js';
import { defaultMarketConfig } from '../config/market.js';
import { createBinanceAdapter } from '../exchange/index.js';
import { openCandleCache } from '../market/candle-cache.js';
import { syncCandles } from '../market/candle-sync.js';
import { CandlesSyncArgsError, parseCandlesSyncArgs } from './candles-sync-args.js';

try {
  const request = parseCandlesSyncArgs(
    process.argv.slice(2),
    { symbols: defaultMarketConfig.symbols, intervals: defaultMarketConfig.intervals, earliestFrom: defaultCandleCacheConfig.earliestFrom },
    Date.now(),
  );
  const logger = pino({ level: process.env.LOG_LEVEL ?? 'info' });
  const adapter = createBinanceAdapter(defaultMarketConfig, logger);
  // Sin reloj medido, getKlines descarta la vela más nueva de cada pedido (ver la nota de TB-5).
  await adapter.clock.sync();
  const cache = openCandleCache(defaultCandleCacheConfig.dbPath);
  try {
    await syncCandles({ adapter, cache, logger, pageSize: defaultCandleCacheConfig.pageSize }, request);
  } finally {
    cache.close();
  }
  process.exit(0);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(error instanceof CandlesSyncArgsError ? message : `candles:sync falló: ${message}`);
  process.exit(1);
}
