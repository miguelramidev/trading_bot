// Arranque de la aplicación: levanta el feed de mercado y registra cada vela cerrada (`candle_closed`).
// Recibe el adaptador por parámetro (el real en src/index.ts, uno falso en los tests); no conoce el SDK de Binance.
import { defaultMarketConfig, type MarketConfig } from './config/market.js';
import type { Env } from './config/env.js';
import type { ExchangeAdapter, ExchangeLogger } from './exchange/index.js';
import { createMarketFeed, type FeedClock, type MarketFeed } from './market/index.js';

/** Dependencias de `startApp`. */
export interface AppDeps {
  env: Env;
  logger: ExchangeLogger;
  adapter: ExchangeAdapter;
  /** Por defecto, `defaultMarketConfig`. */
  config?: MarketConfig;
  /** Reloj del servidor, si el adaptador tiene uno. */
  clock?: FeedClock;
}

/** La aplicación en marcha. */
export interface App {
  feed: MarketFeed;
  /** Cierra el feed y sus conexiones. */
  stop(): Promise<void>;
}

/**
 * Arranca el feed y registra cada vela cerrada nueva.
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
  await feed.start();
  return { feed, stop: () => feed.stop() };
}
