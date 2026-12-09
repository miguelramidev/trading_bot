// Feed de mercado: junta el adaptador de Binance con el almacén de velas. Sin red propia (todo pasa por ExchangeAdapter).
// Arranca cargando el historial por REST, recibe velas cerradas por websocket y, ante cortes o huecos, rellena por REST
// con un único camino (`syncSeries`). Cada vela nueva se emite una sola vez y en orden.
import type { MarketConfig } from '../config/market.js';
import {
  INTERVAL_MS,
  type Candle,
  type ExchangeAdapter,
  type ExchangeLogger,
  type Funding,
  type KlineSubscription,
  type SeriesKey,
  type SymbolFilters,
} from '../exchange/types.js';
import { createCandleStore, seriesId } from './candle-store.js';

/** De dónde llegó la vela: del websocket o del REST (relleno). */
export type CandleSource = 'ws' | 'rest';

/** Lo que el feed necesita del reloj del servidor (un `ServerClock` lo cumple). Opcional. */
export interface FeedClock {
  sync(): Promise<number>;
  readonly offsetMs: number;
  /** Hora corregida del servidor. Si está, el relleno pide solo el tamaño del hueco. */
  now?(): number;
}

/** Dependencias del feed. */
export interface MarketFeedDeps {
  adapter: ExchangeAdapter;
  config: MarketConfig;
  logger: ExchangeLogger;
  /** Si está, se sincroniza al arrancar y en cada refresco, y su diferencia va en `market_ready`. */
  clock?: FeedClock;
  /** Aleatorio para la variación del backoff (por defecto `Math.random`). */
  random?: () => number;
}

/** Feed de mercado. */
export interface MarketFeed {
  /** Carga filtros, funding e historial, y abre el websocket. Si falla, registra `market_start_failed` y rechaza. */
  start(): Promise<void>;
  /** Velas de una serie, de la más vieja a la más nueva. */
  candles(key: SeriesKey): Candle[];
  /** Filtros del par (exchangeInfo), o undefined si no es uno de los pares. */
  filters(symbol: string): SymbolFilters | undefined;
  /** Funding del par al arrancar, o undefined. */
  funding(symbol: string): Funding | undefined;
  /** Registra un oyente que recibe cada vela cerrada nueva, una vez y en orden. No se emite la carga inicial. */
  onCandleClosed(listener: (candle: Candle, source: CandleSource) => void): void;
  /** Cierra el websocket y los timers. */
  stop(): Promise<void>;
}

type SeriesMode = 'syncing' | 'live';

interface SeriesState {
  mode: SeriesMode;
  /** Velas del websocket que llegaron mientras la serie se sincroniza. */
  buffer: Candle[];
  /** Relleno en curso, si hay uno. */
  running: Promise<void> | null;
  /** Pidieron otro relleno mientras había uno en curso. */
  again: boolean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Crea el feed. Las series son todos los pares por todas las temporalidades de la configuración. */
export function createMarketFeed(deps: MarketFeedDeps): MarketFeed {
  const { adapter, config, logger, clock } = deps;
  const random = deps.random ?? Math.random;
  const store = createCandleStore(config.historyCandles);
  const keys: SeriesKey[] = config.symbols.flatMap((symbol) => config.intervals.map((interval) => ({ symbol, interval })));
  const states = new Map<string, SeriesState>(
    keys.map((key) => [seriesId(key), { mode: 'syncing', buffer: [], running: null, again: false }]),
  );
  const listeners: ((candle: Candle, source: CandleSource) => void)[] = [];
  /** Esperas de backoff en curso: `stop()` las resuelve para que ningún relleno quede colgado. */
  const pendingWaits = new Set<() => void>();
  let filtersBySymbol = new Map<string, SymbolFilters>();
  let fundingBySymbol = new Map<string, Funding>();
  let subscription: KlineSubscription | null = null;
  let refreshTimer: NodeJS.Timeout | null = null;
  let stalledTimer: NodeJS.Timeout | null = null;
  let resyncAllRunning = false;
  let resyncAllAgain = false;
  let ready = false;
  let stopped = false;
  /** Hubo un corte o reconexión antes de terminar la carga inicial: hay que rellenar apenas termine. */
  let resyncAfterStart = false;

  function stateOf(key: SeriesKey): SeriesState {
    const state = states.get(seriesId(key));
    if (state === undefined) throw new Error(`serie desconocida: ${seriesId(key)}`);
    return state;
  }

  /**
   * Espera con backoff exponencial y variación aleatoria en [50 %, 100 %]; `stop()` la resuelve antes.
   * Misma fórmula que `backoffDelay` de src/exchange/rest.ts, que no se importa porque `exchange/index.ts` no la
   * exporta y rest.ts arrastra el SDK de Binance (src/market/ no tiene red).
   */
  function wait(attempt: number): Promise<void> {
    if (stopped) return Promise.resolve();
    const ms = Math.min(config.reconnectMaxMs, config.reconnectBaseMs * 2 ** attempt) * (0.5 + random() * 0.5);
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        pendingWaits.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      pendingWaits.add(done);
    });
  }

  function emit(added: readonly Candle[], source: CandleSource): void {
    if (stopped) return;
    for (const candle of added) {
      for (const listener of listeners) {
        try {
          listener(candle, source);
        } catch (error) {
          logger.error({ symbol: candle.symbol, interval: candle.interval, error: errorMessage(error) }, 'candle_listener_failed');
        }
      }
    }
  }

  /** Velas a pedir al REST: el tamaño del hueco (mínimo 2, tope `historyCandles`); sin reloj o serie vacía, el tope. */
  function gapLimit(key: SeriesKey, last: Candle | undefined): number {
    if (last === undefined || clock?.now === undefined) return config.historyCandles;
    const missing = Math.ceil((clock.now() - last.openTime) / INTERVAL_MS[key.interval]) + 1;
    return Math.min(config.historyCandles, Math.max(2, missing));
  }

  /**
   * Único camino para rellenar una serie: pide el REST desde la última vela guardada (o el historial entero si la
   * serie está vacía o el hueco supera `historyCandles`), fusiona y vacía el buffer del websocket.
   * Los errores se propagan: quien llama decide si reintenta. `emitRest` es false en la carga inicial.
   */
  async function syncSeries(key: SeriesKey, emitRest: boolean): Promise<{ from: number | null; count: number }> {
    const state = stateOf(key);
    const last = store.last(key);
    const limit = gapLimit(key, last);
    let fetched: Candle[];
    if (last === undefined) {
      fetched = await adapter.getKlines(key.symbol, key.interval, { limit });
    } else {
      fetched = await adapter.getKlines(key.symbol, key.interval, { startTime: last.openTime + INTERVAL_MS[key.interval], limit });
      if (fetched.length >= limit) {
        // El hueco es tan grande que no se puede garantizar contiguidad: se recarga la serie entera.
        store.clear(key);
        fetched = await adapter.getKlines(key.symbol, key.interval, { limit });
      }
    }
    const fromRest = store.merge(key, fetched);
    if (fromRest.gapAt !== null) throw new Error(`el REST dejó un hueco en ${seriesId(key)} desde ${fromRest.gapAt}`);
    if (emitRest) emit(fromRest.added, 'rest');
    const buffered = state.buffer.splice(0).sort((a, b) => a.openTime - b.openTime);
    const fromWs = store.merge(key, buffered);
    emit(fromWs.added, 'ws');
    if (fromWs.gapAt !== null) throw new Error(`hueco en el buffer de ${seriesId(key)} desde ${fromWs.gapAt}`);
    return { from: last?.openTime ?? null, count: fromRest.added.length + fromWs.added.length };
  }

  async function runResync(key: SeriesKey, state: SeriesState): Promise<void> {
    let attempt = 0;
    do {
      state.again = false;
      try {
        const { from, count } = await syncSeries(key, true);
        attempt = 0;
        if (!stopped) logger.info(
          { symbol: key.symbol, interval: key.interval, from: from === null ? null : new Date(from).toISOString(), count },
          'gap_filled',
        );
      } catch (error) {
        if (stopped) break;
        state.again = true;
        logger.warn({ symbol: key.symbol, interval: key.interval, attempt, error: errorMessage(error) }, 'gap_fill_failed');
        await wait(attempt);
        attempt += 1;
      }
    } while (state.again && !stopped);
    if (!stopped) state.mode = 'live';
  }

  /** Pone la serie en `syncing` y la rellena con reintentos. Si ya hay un relleno, pide que se repita. */
  function resync(key: SeriesKey): Promise<void> {
    const state = stateOf(key);
    state.mode = 'syncing';
    if (state.running !== null) {
      state.again = true;
      return state.running;
    }
    state.running = runResync(key, state).finally(() => {
      state.running = null;
    });
    return state.running;
  }

  /**
   * Rellena todas las series en serie (una por vez, para no gastar el peso en ráfaga). Si piden otro relleno general
   * mientras corre, repite la vuelta al terminar.
   */
  function resyncAll(): void {
    for (const key of keys) stateOf(key).mode = 'syncing';
    if (resyncAllRunning) {
      resyncAllAgain = true;
      return;
    }
    resyncAllRunning = true;
    void (async () => {
      do {
        resyncAllAgain = false;
        for (const key of keys) {
          if (stopped) break;
          await resync(key);
        }
      } while (resyncAllAgain && !stopped);
      resyncAllRunning = false;
    })();
  }

  function onCandle(candle: Candle): void {
    if (stopped) return;
    const key = { symbol: candle.symbol, interval: candle.interval };
    const state = states.get(seriesId(key));
    if (state === undefined) return;
    if (state.mode === 'syncing') {
      state.buffer.push(candle);
      return;
    }
    const { added, gapAt } = store.merge(key, [candle]);
    emit(added, 'ws');
    if (gapAt !== null) {
      logger.warn({ ...key, expectedOpenTime: new Date(gapAt).toISOString() }, 'gap_detected');
      state.buffer.push(candle);
      void resync(key);
    }
  }

  function clearStalledTimer(): void {
    if (stalledTimer === null) return;
    clearTimeout(stalledTimer);
    stalledTimer = null;
  }

  function onDown(reason: string): void {
    if (stopped) return;
    if (!ready) {
      resyncAfterStart = true;
    } else {
      for (const key of keys) stateOf(key).mode = 'syncing';
    }
    if (stalledTimer !== null) return;
    stalledTimer = setTimeout(() => {
      logger.warn({ stalledWarnMs: config.stalledWarnMs, reason }, 'market_data_stalled');
    }, config.stalledWarnMs);
  }

  function onOpen(info: { reconnect: boolean }): void {
    if (stopped || !info.reconnect) return;
    clearStalledTimer();
    if (!ready) {
      resyncAfterStart = true;
      return;
    }
    resyncAll();
  }

  async function refresh(): Promise<void> {
    try {
      await clock?.sync();
      filtersBySymbol = await adapter.getExchangeInfo(config.symbols);
    } catch (error) {
      logger.warn({ error: errorMessage(error) }, 'exchange_info_refresh_failed');
    }
  }

  async function start(): Promise<void> {
    let step = 'clock';
    try {
      await clock?.sync();
      step = 'exchange_info';
      filtersBySymbol = await adapter.getExchangeInfo(config.symbols);
      step = 'funding';
      fundingBySymbol = await adapter.getFunding(config.symbols);
      step = 'subscribe';
      subscription = adapter.subscribeKlines(keys, { onCandle, onOpen, onDown });
      for (const key of keys) {
        step = `klines ${seriesId(key)}`;
        await syncSeries(key, false);
        stateOf(key).mode = 'live';
      }
    } catch (error) {
      logger.error({ step, error: errorMessage(error) }, 'market_start_failed');
      await stop();
      throw error;
    }
    ready = true;
    logger.info(
      {
        symbols: config.symbols,
        intervals: config.intervals,
        series: keys.map((key) => ({ ...key, candles: store.series(key).length })),
        clockOffsetMs: clock?.offsetMs ?? null,
      },
      'market_ready',
    );
    if (resyncAfterStart) resyncAll();
    refreshTimer = setInterval(() => void refresh(), config.exchangeInfoRefreshMs);
  }

  async function stop(): Promise<void> {
    stopped = true;
    if (refreshTimer !== null) clearInterval(refreshTimer);
    clearStalledTimer();
    for (const done of [...pendingWaits]) done();
    await subscription?.close();
  }

  return {
    start,
    candles: (key) => store.series(key),
    filters: (symbol) => filtersBySymbol.get(symbol),
    funding: (symbol) => fundingBySymbol.get(symbol),
    onCandleClosed: (listener) => {
      listeners.push(listener);
    },
    stop,
  };
}
