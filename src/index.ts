// Punto de entrada: valida el entorno, conecta a Binance (solo lectura, sin key) y registra las velas cerradas.
// Con SIGINT o SIGTERM cierra las conexiones y termina en 0; si el arranque falla, termina en 1.
import { pino } from 'pino';
import { startApp } from './app.js';
import { parseEnv } from './config/env.js';
import { defaultMarketConfig } from './config/market.js';
import { createBinanceAdapter } from './exchange/index.js';

try {
  const env = parseEnv(process.env);
  const logger = pino({ level: env.LOG_LEVEL });
  const adapter = createBinanceAdapter(defaultMarketConfig, logger);
  const app = await startApp({ env, logger, adapter, clock: adapter.clock });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      logger.info({ signal }, 'shutdown');
      void app.stop().finally(() => process.exit(0));
    });
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
