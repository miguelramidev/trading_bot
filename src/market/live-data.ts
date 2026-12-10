// Datos en vivo de la corrida de papel (TB-35, docs/design/TB-35-modo-papel.md sección 1): baja por REST la misma historia que lee el
// backtest de la caché (`historyRange`), la mantiene al día con las velas cerradas del feed, completa el funding ya liquidado y emite
// un aviso por cada cierre T de 1h cuando llegaron las velas de todos los pares (la "barrera"). Todo vía `ExchangeAdapter`; solo velas
// cerradas (regla 4) y ninguna llamada que opere (regla 1).
import type { PaperConfig } from '../config/paper.js';
import type { RawSymbolData } from '../backtest/assemble.js';
import { historyRange } from '../backtest/assemble.js';
import {
  INTERVAL_MS,
  type Candle,
  type ExchangeAdapter,
  type ExchangeLogger,
  type FundingRateRow,
  type Interval,
  type SeriesKey,
  type SymbolFilters,
} from '../exchange/types.js';
import { createCandleStore, seriesId } from './candle-store.js';
import type { MarketFeed } from './feed.js';

/** Velas por pedido de `klines` (el máximo de Binance). */
const KLINES_PAGE = 1500;
/** Filas por pedido de `fundingRate` (el máximo de Binance). */
const FUNDING_PAGE = 1000;
/**
 * Filas por pedido en los reintentos de la fila de funding. Con `limit` > 200 Binance baja el tope de `fundingRate` de 500 a 100 pedidos
 * cada 5 minutos por IP, y con varios pares esperando la fila se pasaría y banearía todo el REST. Entre un cobro y el siguiente cabe
 * una fila nueva: 100 sobra. `FUNDING_PAGE` queda solo para la descarga inicial de la historia.
 */
const FUNDING_RETRY_PAGE = 100;

/** Cuánto tardó un cierre: `late` es true si el aviso sale más de `lateAfterMs` después de T. */
export interface CloseInfo {
  late: boolean;
}

/** Dependencias de `createLiveMarketData`. */
export interface LiveMarketDataDeps {
  adapter: ExchangeAdapter;
  /** Feed ya creado; tiene que estar arrancado (o arrancar) para que lleguen velas y estén los filtros. */
  feed: Pick<MarketFeed, 'onCandleClosed' | 'filters'>;
  /** Pares de la corrida, en el orden en que se evalúan. */
  symbols: readonly string[];
  /** Inicio de la corrida (ms UTC): de acá sale el inicio de la historia. */
  runStart: number;
  /** Velas de 4h de historia antes del inicio (`market.historyCandles`, como el backtest). */
  historyCandles: number;
  /** Días de velas de 1d antes del inicio (`trend.historyDays`). */
  historyDays: number;
  /** Temporalidades que sigue el feed (`market.intervals`): tienen que ser 1h, 4h y 1d, o el cierre esperaría para siempre. */
  intervals: readonly Interval[];
  config: Pick<PaperConfig, 'closeBarrierMs' | 'slowCloseBarrierMs' | 'fundingRetryMs' | 'fundingLateRetryMs' | 'lateAfterMs'>;
  logger: ExchangeLogger;
  /** Hora actual (ms UTC); la del servidor si hay reloj sincronizado. */
  clock: { now(): number };
}

/** Datos en vivo de la corrida. */
export interface LiveMarketData {
  /**
   * Baja la historia y el funding, deja los filtros de los pares como los de la corrida y, si ya hay un cierre completo posterior al
   * inicio, avisa de él (el recálculo de arranque). Los oyentes se registran antes de llamarla.
   * @throws si falla alguna descarga o faltan los filtros de un par (el feed tiene que estar arrancado).
   */
  start(): Promise<void>;
  /** Registra un oyente de cierres completos (T = fin de la vela de 1h, ms UTC). Un cierre incompleto no se avisa: espera lo que le falta. */
  onCloseReady(listener: (t: number, info: CloseInfo) => void): void;
  /** Datos crudos de cada par con lo que existe en el cierre `t`: velas que terminaron en `t` o antes y funding hasta `t`. */
  rawAt(t: number): Record<string, RawSymbolData>;
  /** Cancela los timers. */
  stop(): void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface PendingClose {
  /** Aviso a `closeBarrierMs`: el cierre tarda más de lo normal. */
  warn: NodeJS.Timeout;
  /** Aviso a `slowCloseBarrierMs`: el cierre sigue incompleto y no se evalúa hasta que llegue lo que falta. */
  giveUp: NodeJS.Timeout;
}

/** Crea los datos en vivo. No hace nada hasta `start()`. */
export function createLiveMarketData(deps: LiveMarketDataDeps): LiveMarketData {
  const { adapter, feed, symbols, runStart, config, logger, clock } = deps;
  const absent = (['1h', '4h', '1d'] as const).filter((interval) => !deps.intervals.includes(interval));
  if (absent.length > 0) {
    throw new Error(`El modo papel necesita seguir 1h, 4h y 1d: a market.intervals le falta ${absent.join(', ')}.`);
  }
  // Sin tope por serie: la corrida necesita toda la historia más las velas nuevas.
  const store = createCandleStore(Infinity);
  const range = historyRange(runStart, runStart, deps.historyCandles, deps.historyDays);
  const keys: SeriesKey[] = symbols.flatMap((symbol) => (['1h', '4h', '1d'] as const).map((interval) => ({ symbol, interval })));
  const listeners: ((t: number, info: CloseInfo) => void)[] = [];
  const pending = new Map<number, PendingClose>();
  const backfilling = new Set<string>();
  const filters = new Map<string, SymbolFilters>();
  const filtersChanged = new Set<string>();
  const funding = new Map<string, FundingRateRow[]>();
  const nextFunding = new Map<string, number>();
  const sleeps = new Set<() => void>();
  const settling = new Map<string, Promise<void>>();
  /** Cobros (`par|próximo cobro`) cuyo `funding_row_late` ya se registró. */
  const lateLogged = new Set<string>();
  /** Velas del feed que llegaron mientras se bajaba la historia. */
  const buffer: Candle[] = [];
  let filtersFetchedAt = 0;
  let ready = false;
  let stopped = false;
  /** Último cierre avisado; los anteriores no se avisan de nuevo. */
  let lastEmitted = runStart;

  const endOf = (candle: Candle): number => candle.openTime + INTERVAL_MS[candle.interval];

  function sleep(ms: number): Promise<void> {
    if (stopped) return Promise.resolve();
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        sleeps.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      sleeps.add(done);
    });
  }

  /** Velas cerradas de una serie desde `from`, paginando. */
  async function fetchCandles(key: SeriesKey, from: number): Promise<Candle[]> {
    const all: Candle[] = [];
    let startTime = from;
    for (;;) {
      const page = await adapter.getKlines(key.symbol, key.interval, { startTime, limit: KLINES_PAGE });
      all.push(...page);
      const last = page.at(-1);
      if (last === undefined || page.length < KLINES_PAGE) return all;
      startTime = last.openTime + INTERVAL_MS[key.interval];
    }
  }

  /** Filas de funding del par entre `from` y ahora, paginando. */
  async function fetchFunding(symbol: string, from: number, pageSize: number = FUNDING_PAGE): Promise<FundingRateRow[]> {
    const all: FundingRateRow[] = [];
    let startTime = from;
    for (;;) {
      const page = await adapter.getFundingRateHistory(symbol, { startTime, endTime: clock.now(), limit: pageSize });
      all.push(...page);
      const last = page.at(-1);
      if (last === undefined || page.length < pageSize) return all;
      startTime = last.fundingTime + 1;
    }
  }

  function startOf(interval: Interval): number {
    return interval === '1d' ? range.candles1dFrom : range.candlesFrom;
  }

  /**
   * Series que todavía no llegaron al cierre `t`: la de 1h hasta `t`, la de 4h hasta el último cierre de 4h y la de 1d hasta el
   * último cierre diario. Así, tras un corte, un cierre no se evalúa con la 4h o la 1d vieja de un par que todavía se está rellenando.
   */
  function missingAt(t: number): string[] {
    const required = (interval: Interval): number => Math.floor(t / INTERVAL_MS[interval]) * INTERVAL_MS[interval];
    return keys
      .filter((key) => (store.last(key)?.openTime ?? Number.NEGATIVE_INFINITY) + INTERVAL_MS[key.interval] < required(key.interval))
      .map(seriesId);
  }

  function deliver(t: number): void {
    const info: CloseInfo = { late: clock.now() - t > config.lateAfterMs };
    for (const listener of listeners) {
      try {
        listener(t, info);
      } catch (error) {
        logger.error({ t: new Date(t).toISOString(), error: errorMessage(error) }, 'close_listener_failed');
      }
    }
  }

  function checkFilters(): void {
    for (const symbol of symbols) {
      const now = feed.filters(symbol);
      if (now === undefined || filtersChanged.has(symbol)) continue;
      if (JSON.stringify(now) !== JSON.stringify(filters.get(symbol))) {
        filtersChanged.add(symbol);
        logger.warn({ symbol, kept: filters.get(symbol), refreshed: now }, 'filters_changed');
      }
    }
  }

  /** Pares cuyo cobro de funding ya pasó y todavía no tienen su fila publicada. */
  function unsettled(candidates: readonly string[]): string[] {
    return candidates.filter((symbol) => {
      const due = nextFunding.get(symbol) ?? Number.POSITIVE_INFINITY;
      return !(funding.get(symbol) ?? []).some((row) => row.fundingTime >= due);
    });
  }

  /** Pares cuya fila de funding del último cobro (≤ `t`) todavía no está. */
  function fundingMissingAt(t: number): string[] {
    return unsettled(symbols.filter((symbol) => (nextFunding.get(symbol) ?? Number.POSITIVE_INFINITY) <= t));
  }

  /** Lo que falta para evaluar `t`: series de velas y filas de funding. Vacío = cierre completo. */
  function incompleteAt(t: number): { missing: string[]; fundingMissing: string[] } {
    return { missing: missingAt(t), fundingMissing: fundingMissingAt(t) };
  }

  /** Avisa el cierre `t` (ya completo): descarta los cierres pendientes anteriores, que el recálculo de `t` cubre, y llama a los oyentes. */
  function trigger(t: number): void {
    for (const [other, item] of pending) {
      if (other > t) continue;
      clearTimeout(item.warn);
      clearTimeout(item.giveUp);
      pending.delete(other);
    }
    if (stopped || t <= lastEmitted) return;
    lastEmitted = t;
    checkFilters();
    deliver(t);
  }

  /** Avisa los cierres pendientes que ya están completos. Un cierre incompleto no se evalúa nunca: espera lo que le falta. */
  function checkPending(): void {
    for (const t of [...pending.keys()].sort((a, b) => a - b)) {
      if (!pending.has(t)) continue;
      const { missing, fundingMissing } = incompleteAt(t);
      if (missing.length === 0 && fundingMissing.length === 0) trigger(t);
    }
  }

  /** Suma las filas nuevas a las del par sin duplicar por `fundingTime`, releyendo lo guardado (otro pedido pudo escribir mientras tanto). */
  function mergeFunding(symbol: string, fetched: readonly FundingRateRow[]): void {
    const current = funding.get(symbol) ?? [];
    const known = new Set(current.map((row) => row.fundingTime));
    const added = fetched.filter((row) => !known.has(row.fundingTime));
    if (added.length > 0) funding.set(symbol, [...current, ...added].sort((a, b) => a.fundingTime - b.fundingTime));
  }

  /**
   * Busca la fila del cobro pendiente de un par: cada `fundingRetryMs` hasta `slowCloseBarrierMs` (después registra `funding_row_late`, una
   * vez por cobro) y cada `fundingLateRetryMs` hasta una hora después de empezar. Al llegar la fila refresca el próximo cobro y avisa los
   * cierres que quedaron completos.
   */
  async function waitFundingRow(symbol: string): Promise<void> {
    const due = nextFunding.get(symbol);
    if (due === undefined) return;
    const startedAt = clock.now();
    for (;;) {
      if (stopped) return;
      const rows = funding.get(symbol) ?? [];
      const lastRow = rows.at(-1);
      const from = lastRow === undefined ? range.fundingFrom : lastRow.fundingTime + 1;
      mergeFunding(symbol, await fetchFunding(symbol, from, FUNDING_RETRY_PAGE));
      if (unsettled([symbol]).length === 0) break;
      const waited = clock.now() - startedAt;
      if (stopped || waited >= INTERVAL_MS['1h']) return;
      if (waited >= config.slowCloseBarrierMs && nextFunding.get(symbol) === due && !lateLogged.has(`${symbol}|${due}`)) {
        lateLogged.add(`${symbol}|${due}`);
        logger.warn({ symbol, due: new Date(due).toISOString() }, 'funding_row_late');
      }
      await sleep(waited >= config.slowCloseBarrierMs ? config.fundingLateRetryMs : config.fundingRetryMs);
    }
    // Primero el cierre: si `getFunding` falla, la fila ya está y el cierre no tiene por qué esperar a la vela siguiente.
    checkPending();
    for (const [name, item] of await adapter.getFunding([symbol])) nextFunding.set(name, item.nextFundingTime);
  }

  /** Un solo pedido de funding por par a la vez: los cierres que lo necesitan comparten la misma promesa. */
  function settleFunding(symbol: string): void {
    if (settling.has(symbol)) return;
    const task = waitFundingRow(symbol)
      .catch((error: unknown) => {
        logger.warn({ symbol, error: errorMessage(error) }, 'funding_settle_failed');
      })
      .finally(() => settling.delete(symbol));
    settling.set(symbol, task);
  }

  /** Empieza a esperar el cierre `t`: avisa si tarda (`closeBarrierMs`), da por incompleto a `slowCloseBarrierMs` y busca el funding. */
  function track(t: number): void {
    if (pending.has(t)) return;
    const report = (message: string, waitedMs: number): void => {
      if (pending.has(t)) logger.warn({ t: new Date(t).toISOString(), ...incompleteAt(t), waitedMs }, message);
    };
    pending.set(t, {
      warn: setTimeout(() => report('close_barrier_timeout', config.closeBarrierMs), config.closeBarrierMs),
      giveUp: setTimeout(() => report('close_incomplete', config.slowCloseBarrierMs), config.slowCloseBarrierMs),
    });
    for (const symbol of fundingMissingAt(t)) settleFunding(symbol);
  }

  /** Procesa velas nuevas ya guardadas: espera cada cierre nuevo y avisa los que quedaron completos. */
  function onAdded(added: readonly Candle[]): void {
    for (const candle of added) {
      const t = endOf(candle);
      if (t > lastEmitted) track(t);
    }
    checkPending();
  }

  /** Un hueco que el feed no cubrió (no debería pasar): baja lo que falta de esa serie y sigue. */
  async function backfill(key: SeriesKey, gapAt: number): Promise<void> {
    const id = seriesId(key);
    if (backfilling.has(id)) return;
    backfilling.add(id);
    logger.warn({ ...key, gapAt: new Date(gapAt).toISOString() }, 'live_data_gap');
    try {
      const last = store.last(key);
      const added = store.merge(key, await fetchCandles(key, (last?.openTime ?? gapAt - INTERVAL_MS[key.interval]) + INTERVAL_MS[key.interval])).added;
      onAdded(added);
    } catch (error) {
      logger.error({ ...key, error: errorMessage(error) }, 'live_data_backfill_failed');
    } finally {
      backfilling.delete(id);
    }
  }

  function ingest(candle: Candle): void {
    if (stopped) return;
    const key = { symbol: candle.symbol, interval: candle.interval };
    if (!ready) {
      buffer.push(candle);
      return;
    }
    const { added, gapAt } = store.merge(key, [candle]);
    onAdded(added);
    if (gapAt !== null) void backfill(key, gapAt);
  }

  feed.onCandleClosed((candle) => {
    if (keys.some((key) => seriesId(key) === seriesId(candle))) ingest(candle);
  });

  async function start(): Promise<void> {
    for (const symbol of symbols) {
      const symbolFilters = feed.filters(symbol);
      if (symbolFilters === undefined) throw new Error(`faltan los filtros de ${symbol}: el feed tiene que estar arrancado`);
      filters.set(symbol, symbolFilters);
    }
    filtersFetchedAt = clock.now();
    for (const key of keys) store.merge(key, await fetchCandles(key, startOf(key.interval)));
    for (const symbol of symbols) funding.set(symbol, await fetchFunding(symbol, range.fundingFrom));
    for (const [symbol, item] of await adapter.getFunding(symbols)) nextFunding.set(symbol, item.nextFundingTime);
    ready = true;
    const buffered = buffer.splice(0).sort((a, b) => a.openTime - b.openTime);
    for (const candle of buffered) {
      const key = { symbol: candle.symbol, interval: candle.interval };
      const { gapAt } = store.merge(key, [candle]);
      if (gapAt !== null) void backfill(key, gapAt);
    }
    const ends = symbols.map((symbol) => {
      const last = store.last({ symbol, interval: '1h' });
      return last === undefined ? runStart : endOf(last);
    });
    const first = Math.min(...ends);
    if (first > runStart) {
      track(first);
      checkPending();
    }
  }

  function rawAt(t: number): Record<string, RawSymbolData> {
    const closed = (symbol: string, interval: Interval): Candle[] =>
      store.series({ symbol, interval }).filter((candle) => endOf(candle) <= t);
    const raw: Record<string, RawSymbolData> = {};
    for (const symbol of symbols) {
      const symbolFilters = filters.get(symbol);
      if (symbolFilters === undefined) throw new Error(`faltan los filtros de ${symbol}: llamá a start() antes`);
      raw[symbol] = {
        filters: symbolFilters,
        filtersFetchedAt,
        candles1h: closed(symbol, '1h'),
        candles4h: closed(symbol, '4h'),
        candles1d: closed(symbol, '1d'),
        funding: (funding.get(symbol) ?? []).filter((row) => row.fundingTime <= t),
        candleGaps: { '1h': [], '4h': [], '1d': [] },
        fundingGaps: [],
      };
    }
    return raw;
  }

  return {
    start,
    onCloseReady: (listener) => {
      listeners.push(listener);
    },
    rawAt,
    stop: () => {
      stopped = true;
      for (const item of pending.values()) {
        clearTimeout(item.warn);
        clearTimeout(item.giveUp);
      }
      pending.clear();
      for (const done of [...sleeps]) done();
    },
  };
}
