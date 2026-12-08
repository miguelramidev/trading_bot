// Punto de entrada mínimo: valida el entorno, escribe un log JSON y termina.
import { pino } from 'pino';
import { parseEnv } from './config/env.js';

try {
  const env = parseEnv(process.env);
  const logger = pino({ level: env.LOG_LEVEL });
  logger.info({ nodeEnv: env.NODE_ENV }, 'trading_bot: entorno válido, nada más que hacer todavía');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
