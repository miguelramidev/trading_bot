// Punto de entrada: valida el entorno, conecta a Binance (solo lectura, sin key) y arranca el modo papel (en memoria, sin base todavía).
// Con SIGINT o SIGTERM cierra las conexiones y termina en 0; si el arranque falla, termina en 1.
import { pino } from 'pino';
import { startApp } from './app.js';
import { parseEnv } from './config/env.js';
import { defaultMarketConfig } from './config/market.js';
import { defaultPaperConfig } from './config/paper.js';
import { createBinanceAdapter } from './exchange/index.js';
import { buildPaperRun, nextFullHour } from './tracking/paper-runner.js';

try {
  const env = parseEnv(process.env);
  const logger = pino({ level: env.LOG_LEVEL });
  const adapter = createBinanceAdapter(defaultMarketConfig, logger);
  const run = buildPaperRun(nextFullHour(Date.now()), defaultMarketConfig.symbols);
  const app = await startApp({ env, logger, adapter, clock: adapter.clock, paper: { run, config: defaultPaperConfig } });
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
