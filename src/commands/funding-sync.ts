// CLI de `pnpm funding:sync`: lee los argumentos, abre la caché local y descarga el funding histórico y los filtros de los pares
// con el adaptador real de Binance (solo datos de mercado, sin key). Termina en 0; con un argumento inválido o una falla,
// imprime el motivo y termina en 1.
import { pino } from 'pino';
import { defaultCandleCacheConfig } from '../config/candle-cache.js';
import { defaultMarketConfig } from '../config/market.js';
import { createBinanceAdapter } from '../exchange/index.js';
import { openCandleCache } from '../market/candle-cache.js';
import { syncFunding } from '../market/funding-sync.js';
import { CandlesSyncArgsError, parseCandlesSyncArgs } from './candles-sync-args.js';

try {
  const request = parseCandlesSyncArgs(
    process.argv.slice(2),
    { symbols: defaultMarketConfig.symbols, intervals: [], earliestFrom: defaultCandleCacheConfig.earliestFrom },
    Date.now(),
    { allowInterval: false },
  );
  const logger = pino({ level: process.env.LOG_LEVEL ?? 'info' });
  const adapter = createBinanceAdapter(defaultMarketConfig, logger);
  const cache = openCandleCache(defaultCandleCacheConfig.dbPath);
  try {
    await syncFunding(
      {
        adapter,
        cache,
        logger,
        pageSize: defaultCandleCacheConfig.fundingPageSize,
        maxGapMs: defaultCandleCacheConfig.maxFundingGapMs,
        now: Date.now,
      },
      { symbols: request.symbols, from: request.from, to: request.to },
    );
  } finally {
    cache.close();
  }
  process.exit(0);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(error instanceof CandlesSyncArgsError ? message : `funding:sync falló: ${message}`);
  process.exit(1);
}
