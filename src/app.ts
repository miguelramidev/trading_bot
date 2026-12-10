// Arranque de la aplicación: levanta el feed de mercado y registra cada vela cerrada (`candle_closed`). Con `paper`, arranca además el
// modo papel (TB-35): datos en vivo de la corrida y el runner que registra las señales en el log (todavía sin base ni Telegram).
// Recibe el adaptador por parámetro (el real en src/index.ts, uno falso en los tests); no conoce el SDK de Binance.
import { defaultMarketConfig, type MarketConfig } from './config/market.js';
import type { Env } from './config/env.js';
import type { PaperConfig } from './config/paper.js';
import type { ExchangeAdapter, ExchangeLogger } from './exchange/index.js';
import { createMarketFeed, type FeedClock, type MarketFeed } from './market/index.js';
import { createLiveMarketData, type LiveMarketData } from './market/live-data.js';
import { createPaperRunner } from './tracking/paper-runner.js';
import type { PaperRun } from './tracking/replay.js';

/** Corrida de papel que arranca la aplicación y su configuración. */
export interface PaperSetup {
  run: PaperRun;
  config: PaperConfig;
}

/** Dependencias de `startApp`. */
export interface AppDeps {
  env: Env;
  logger: ExchangeLogger;
  adapter: ExchangeAdapter;
  /** Por defecto, `defaultMarketConfig`. */
  config?: MarketConfig;
  /** Reloj del servidor, si el adaptador tiene uno. */
  clock?: FeedClock;
  /** Si está, arranca el modo papel con esta corrida. Sin esto, la aplicación solo sigue el mercado. */
  paper?: PaperSetup;
}

/** La aplicación en marcha. */
export interface App {
  feed: MarketFeed;
  /** Cierra el feed y sus conexiones. */
  stop(): Promise<void>;
}

/**
 * Arranca el feed y registra cada vela cerrada nueva; con `paper`, también el modo papel.
 * @throws si el arranque del mercado falla (el feed ya registró `market_start_failed`).
 */
export async function startApp(deps: AppDeps): Promise<App> {
  const { env, logger, adapter, clock } = deps;
  const config = deps.config ?? defaultMarketConfig;
  logger.info({ nodeEnv: env.NODE_ENV }, 'trading_bot: entorno válido, conectando a Binance');
  const feed = createMarketFeed({ adapter, config, logger, ...(clock === undefined ? {} : { clock }) });
  feed.onCandleClosed((candle, source) => {
    logger.info(
      {
        symbol: candle.symbol,
        interval: candle.interval,
        openTime: new Date(candle.openTime).toISOString(),
        close: candle.close,
        source,
      },
      'candle_closed',
    );
  });
  const liveData =
    deps.paper === undefined
      ? undefined
      : startPaper(deps.paper, { adapter, feed, config, logger, now: () => clock?.now?.() ?? Date.now() });
  await feed.start();
  try {
    await liveData?.start();
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : String(error) }, 'paper_start_failed');
    liveData?.stop();
    await feed.stop();
    throw error;
  }
  return {
    feed,
    stop: async () => {
      liveData?.stop();
      await feed.stop();
    },
  };
}

/** Arma los datos en vivo y el runner del modo papel; hay que llamar a `start()` de lo devuelto después de arrancar el feed. */
function startPaper(
  paper: PaperSetup,
  parts: { adapter: ExchangeAdapter; feed: MarketFeed; config: MarketConfig; logger: ExchangeLogger; now: () => number },
): LiveMarketData {
  const { adapter, feed, config, logger, now } = parts;
  const data = createLiveMarketData({
    adapter,
    feed,
    symbols: paper.run.symbols,
    runStart: paper.run.startedAt,
    historyCandles: config.historyCandles,
    intervals: config.intervals,
    historyDays: paper.run.trendConfig.historyDays,
    config: paper.config,
    logger,
    clock: { now },
  });
  createPaperRunner({ run: paper.run, data, config: paper.config, logger, clock: { now } });
  logger.info({ runStart: new Date(paper.run.startedAt).toISOString(), symbols: paper.run.symbols, strategies: paper.run.strategies }, 'paper_run_ready');
  return data;
}
