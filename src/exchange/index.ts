// Punto de entrada de src/exchange/: tipos públicos, el adaptador real de Binance y las duraciones de las temporalidades.
// El resto del bot importa solo desde acá; el SDK de Binance y `ws` no salen de esta carpeta.
export { createBinanceAdapter, type BinanceAdapter } from './binance-adapter.js';
export { INTERVAL_MS } from './types.js';
export type {
  Candle,
  ExchangeAdapter,
  ExchangeLogger,
  Funding,
  Interval,
  KlineHandlers,
  KlineSubscription,
  SeriesKey,
  StreamState,
  SymbolFilters,
} from './types.js';
