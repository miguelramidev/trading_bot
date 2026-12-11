// CLI de `pnpm practice` (TB-46): carga de la caché local los datos del par, abre las sesiones guardadas y arranca el servidor del
// panel de práctica en 127.0.0.1. Sin red ni Binance (regla 1). Es el único lugar con reloj del sistema, azar y UUID reales.
// Termina en 0 con Ctrl+C o SIGTERM; con un argumento inválido, datos que faltan o un puerto ocupado, imprime el motivo y termina en 1.
import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import { loadIntradayData } from '../backtest/intraday-data.js';
import { defaultCandleCacheConfig } from '../config/candle-cache.js';
import { defaultHourlyRegimeConfig } from '../config/hourly-regime.js';
import { defaultPracticeConfig, type PracticeConfig } from '../config/practice.js';
import { defaultTrendConfig } from '../config/trend.js';
import { defaultTrendPullbackConfig } from '../config/trend-pullback.js';
import { MissingCandlesError, openCandleCache } from '../market/candle-cache.js';
import { MissingFiltersError, MissingFundingError } from '../market/funding-cache.js';
import { handle, openPracticeStore, startPracticeServer } from '../practice/index.js';
import { PRACTICE_USAGE, PracticeArgsError, parsePracticeArgs } from './practice-args.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Los comandos de descarga que dejan la caché lista para el panel, con el `--from` que cubre toda la historia que se lee. */
function syncHint(config: PracticeConfig, loadFrom: number): string {
  const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
  const candlesFrom = day(loadFrom - (defaultTrendConfig.historyDays + 1) * DAY_MS);
  const { symbol } = config;
  return [
    'Para dejar la caché lista corré, uno por vez:',
    `  pnpm candles:sync --symbol ${symbol} --interval 5m --interval 15m --interval 1h --interval 1d --from ${candlesFrom}`,
    `  pnpm funding:sync --symbol ${symbol} --from ${day(loadFrom - DAY_MS)}`,
  ].join('\n');
}

/** Lee de la caché todo lo que el panel necesita; con datos que faltan, falla con el motivo y los comandos de descarga. */
function loadData(config: PracticeConfig, loadFrom: number, now: number) {
  const cache = openCandleCache(defaultCandleCacheConfig.dbPath);
  try {
    return loadIntradayData(
      cache,
      { symbol: config.symbol, from: loadFrom, to: now },
      { trend: defaultTrendPullbackConfig, hourly: defaultHourlyRegimeConfig, dailyTrend: defaultTrendConfig },
    );
  } catch (error) {
    if (error instanceof MissingCandlesError || error instanceof MissingFundingError || error instanceof MissingFiltersError) {
      throw new Error(`${error.message}\n${syncHint(config, loadFrom)}`, { cause: error });
    }
    throw error;
  } finally {
    cache.close();
  }
}

/** Texto para la terminal: sin traza; el puerto ocupado y los argumentos inválidos llevan su explicación. */
function describeFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof PracticeArgsError) return message;
  if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') return `El puerto está ocupado: ${message}\nProbá con otro: pnpm practice --port <n>`;
  return `practice falló: ${message}`;
}

try {
  const args = parsePracticeArgs(process.argv.slice(2));
  if (args.help) {
    console.log(PRACTICE_USAGE);
    process.exit(0);
  }
  const config: PracticeConfig = { ...defaultPracticeConfig, port: args.port ?? defaultPracticeConfig.port };
  const logger = pino({ level: process.env.LOG_LEVEL ?? 'info' });
  const started = Date.now();
  const loadFrom = Date.parse(`${config.rangeFrom}T00:00:00Z`) - config.initialHistoryDays * DAY_MS;
  const data = loadData(config, loadFrom, started);
  const store = openPracticeStore(config.storePath);
  try {
    const server = await startPracticeServer({
      port: config.port,
      handle: (request) => handle(request, { data, config, store, random: Math.random, newId: randomUUID, now: Date.now, logger }),
      staticDir: config.staticDir,
      logger,
    });
    logger.info({ url: `http://127.0.0.1:${server.port}`, loadMs: Date.now() - started, candles15m: data.candles15m.length }, 'practice_ready');
    let closing = false;
    const shutdown = (signal: string): void => {
      if (closing) return;
      closing = true;
      logger.info({ signal }, 'practice_shutdown');
      server
        .close()
        .then(() => {
          store.close();
          process.exit(0);
        })
        .catch((error: unknown) => {
          logger.error({ err: error }, 'practice_shutdown_failed');
          process.exit(1);
        });
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (error) {
    store.close();
    throw error;
  }
} catch (error) {
  console.error(describeFailure(error));
  process.exit(1);
}
