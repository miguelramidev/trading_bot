// Punto de entrada de src/market/: velas en memoria, el feed que las mantiene al día y la caché local de velas del backtest (sync y lectura).
export { createCandleStore, type CandleStore, type MergeResult } from './candle-store.js';
export {
  createMarketFeed,
  type CandleSource,
  type FeedClock,
  type MarketFeed,
  type MarketFeedDeps,
} from './feed.js';
export {
  alignRange,
  hasCandleBefore,
  loadCandles,
  MissingCandlesError,
  missingRanges,
  openCandleCache,
  saveBatch,
  seriesStats,
  type CandleBatch,
  type CandleCache,
  type GapKind,
  type GapRange,
  type LoadedCandles,
  type OpenTimeRange,
  type SeriesStats,
} from './candle-cache.js';
export { syncCandles, type SeriesSummary, type SyncDeps, type SyncRequest } from './candle-sync.js';
