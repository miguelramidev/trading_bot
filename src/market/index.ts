// Punto de entrada de src/market/: velas en memoria y el feed que las mantiene al día. Sin red propia.
export { createCandleStore, type CandleStore, type MergeResult } from './candle-store.js';
export {
  createMarketFeed,
  type CandleSource,
  type FeedClock,
  type MarketFeed,
  type MarketFeedDeps,
} from './feed.js';
