// Descarga del histórico de velas cerradas a la caché local (`candles:sync`): por cada serie calcula qué rangos faltan,
// los pide de a uno por `getKlines` (paginando por `startTime`), guarda por lotes y registra los huecos reales de Binance.
// El adaptador, la caché y el logger entran por parámetro; no hay red ni reloj propios.
import { INTERVAL_MS, type Candle, type ExchangeAdapter, type ExchangeLogger, type Interval } from '../exchange/types.js';
import {
  alignRange,
  hasCandleBefore,
  missingRanges,
  saveBatch,
  seriesStats,
  type CandleCache,
  type GapRange,
  type OpenTimeRange,
} from './candle-cache.js';

/** Qué descargar: series (cada par con cada temporalidad) entre `from` y `to`, en ms UTC. */
export interface SyncRequest {
  symbols: readonly string[];
  intervals: readonly Interval[];
  from: number;
  to: number;
}

/** Dependencias del sync. */
export interface SyncDeps {
  adapter: Pick<ExchangeAdapter, 'getKlines'>;
  cache: CandleCache;
  logger: Pick<ExchangeLogger, 'info' | 'warn'>;
  /** Velas por pedido. */
  pageSize: number;
}

/** Resultado de una serie. */
export interface SeriesSummary {
  symbol: string;
  interval: Interval;
  /** Velas que no estaban en la caché. */
  newCandles: number;
  totalCandles: number;
  /** Primera y última vela guardadas (ISO UTC); null si la serie quedó vacía. */
  from: string | null;
  to: string | null;
  /** Huecos reales de Binance registrados en total y en esta corrida. */
  gaps: number;
  newGaps: number;
  requests: number;
  /** Solo si la serie no se descargó: el motivo. */
  skippedReason?: string;
}

/** Huecos que aparecen entre `cursor` y las velas recibidas (`candles` ya ordenadas y dentro del rango). */
function findGaps(
  cache: CandleCache,
  key: { symbol: string; interval: Interval },
  cursor: number,
  candles: readonly Candle[],
): GapRange[] {
  const step = INTERVAL_MS[key.interval];
  const gaps: GapRange[] = [];
  let expected = cursor;
  for (const candle of candles) {
    if (candle.openTime > expected) {
      const atStart = expected === cursor && !hasCandleBefore(cache, key, cursor);
      gaps.push({ from: expected, to: candle.openTime - step, kind: atStart ? 'listing' : 'gap' });
    }
    expected = candle.openTime + step;
  }
  return gaps;
}

/** Descarga un rango faltante; devuelve (velas nuevas, pedidos). */
async function syncRange(
  deps: SyncDeps,
  key: { symbol: string; interval: Interval },
  range: OpenTimeRange,
): Promise<{ inserted: number; requests: number }> {
  const step = INTERVAL_MS[key.interval];
  let cursor = range.from;
  let inserted = 0;
  let requests = 0;
  while (cursor <= range.to) {
    const page = await deps.adapter.getKlines(key.symbol, key.interval, { startTime: cursor, limit: deps.pageSize });
    requests += 1;
    // Vacío: no hay nada más desde `cursor` (por ejemplo, las velas más nuevas todavía no cerraron). No es un hueco.
    if (page.length === 0) break;
    const inRange = page.filter((c) => c.openTime >= cursor && c.openTime <= range.to);
    const gaps = findGaps(deps.cache, key, cursor, inRange);
    const last = inRange[inRange.length - 1];
    // Las velas llegan después del rango: todo lo que falta hasta el final del rango es un hueco.
    if (last === undefined) gaps.push({ from: cursor, to: range.to, kind: hasCandleBefore(deps.cache, key, cursor) ? 'gap' : 'listing' });
    inserted += saveBatch(deps.cache, { candles: inRange, gaps: gaps.map((g) => ({ ...key, ...g })) });
    if (last === undefined || last.openTime >= range.to) break;
    cursor = last.openTime + step;
  }
  return { inserted, requests };
}

/** Sincroniza una serie y arma su resumen. */
async function syncSeries(deps: SyncDeps, key: { symbol: string; interval: Interval }, request: SyncRequest): Promise<SeriesSummary> {
  const gapsBefore = seriesStats(deps.cache, key).gapCount;
  let newCandles = 0;
  let requests = 0;
  for (const range of missingRanges(deps.cache, key, request.from, request.to)) {
    const result = await syncRange(deps, key, range);
    newCandles += result.inserted;
    requests += result.requests;
  }
  const stats = seriesStats(deps.cache, key);
  return {
    ...key,
    newCandles,
    totalCandles: stats.totalCandles,
    from: stats.firstOpenTime === null ? null : new Date(stats.firstOpenTime).toISOString(),
    to: stats.lastOpenTime === null ? null : new Date(stats.lastOpenTime).toISOString(),
    gaps: stats.gapCount,
    // Neto: reclasificar un `listing` o unir huecos puede dejar menos de los que se encontraron.
    newGaps: Math.max(0, stats.gapCount - gapsBefore),
    requests,
  };
}

/**
 * Baja de Binance las velas cerradas que faltan en la caché para cada serie del pedido, una serie y un pedido a la vez
 * (el adaptador controla el peso, los bans y el reloj). Repetirlo solo pide lo que falta. Registra un resumen por serie.
 * @throws Error si el adaptador falla; lo ya guardado se conserva y la próxima corrida sigue desde ahí.
 */
export async function syncCandles(deps: SyncDeps, request: SyncRequest): Promise<SeriesSummary[]> {
  const summaries: SeriesSummary[] = [];
  for (const symbol of request.symbols) {
    for (const interval of request.intervals) {
      if (alignRange(interval, request.from, request.to) === null) {
        const skippedReason = 'el rango pedido no alcanza una vela cerrada entera';
        deps.logger.info({ symbol, interval, skippedReason }, 'candles_sync_series_skipped');
        summaries.push({
          symbol, interval, newCandles: 0, totalCandles: 0, from: null, to: null, gaps: 0, newGaps: 0, requests: 0, skippedReason,
        });
        continue;
      }
      const summary = await syncSeries(deps, { symbol, interval }, request);
      deps.logger.info(summary, 'candles_sync_series');
      summaries.push(summary);
    }
  }
  return summaries;
}
