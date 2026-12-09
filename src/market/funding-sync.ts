// Descarga del funding histórico y de los filtros de par a la caché local (`funding:sync`): por cada par calcula qué rangos faltan,
// pide de a una página por `getFundingRateHistory` (paginando por `startTime`) y guarda cada página con su cobertura.
// El adaptador, la caché, el reloj y el logger entran por parámetro; no hay red ni reloj propios.
import type { ExchangeAdapter, ExchangeLogger } from '../exchange/types.js';
import type { CandleCache, OpenTimeRange } from './candle-cache.js';
import { fundingCoverage, fundingMissingRanges, loadFunding, saveFundingBatch, saveSymbolFilters } from './funding-cache.js';

/** Qué descargar: funding de cada par entre `from` y `to`, en ms UTC. */
export interface FundingSyncRequest {
  symbols: readonly string[];
  from: number;
  to: number;
}

/** Dependencias del sync. */
export interface FundingSyncDeps {
  adapter: Pick<ExchangeAdapter, 'getFundingRateHistory' | 'getExchangeInfo'>;
  cache: CandleCache;
  logger: Pick<ExchangeLogger, 'info' | 'warn'>;
  /** Filas por pedido (máx. 1000). */
  pageSize: number;
  /** Separación máxima entre cobros antes de contarla como hueco (ms). */
  maxGapMs: number;
  /** Reloj (ms UTC) para el `fetchedAt` de los filtros. */
  now: () => number;
}

/** Resultado de un par. */
export interface FundingSeriesSummary {
  symbol: string;
  /** Filas que no estaban en la caché. */
  newRows: number;
  totalRows: number;
  /** Primer y último cobro cubiertos (ISO UTC); null si no hay cobertura. */
  from: string | null;
  to: string | null;
  /** Huecos de más de `maxGapMs` dentro de la cobertura. */
  gaps: number;
  requests: number;
}

/**
 * Margen antes del presente (ms) hasta donde no se da la cobertura por confirmada: Binance puede tardar en publicar la fila
 * del último cobro. Atajo: fijo en 1 h (el intervalo de cobro más corto); pasarlo a `src/config/` si hace falta ajustarlo.
 */
const PUBLISH_MARGIN_MS = 60 * 60 * 1000;

/** Descarga un rango faltante página por página; devuelve (filas nuevas, pedidos). */
async function syncRange(deps: FundingSyncDeps, symbol: string, range: OpenTimeRange): Promise<{ inserted: number; requests: number }> {
  let cursor = range.from;
  let inserted = 0;
  let requests = 0;
  // Un rango del pasado se confirma entero; uno que llega al presente, solo hasta `ahora - margen` (o la última fila recibida).
  const confirmTo = Math.min(range.to, deps.now() - PUBLISH_MARGIN_MS);
  while (cursor <= range.to) {
    const page = await deps.adapter.getFundingRateHistory(symbol, { startTime: cursor, endTime: range.to, limit: deps.pageSize });
    requests += 1;
    const rows = page.filter((r) => r.fundingTime >= cursor && r.fundingTime <= range.to);
    const last = rows[rows.length - 1];
    // Página corta: no hay más hasta `range.to`. Página llena: lo confirmado llega hasta su última fila.
    const isLast = page.length < deps.pageSize || last === undefined || last.fundingTime >= range.to;
    const coveredTo = isLast ? Math.max(confirmTo, last?.fundingTime ?? confirmTo) : last.fundingTime;
    // Sin filas y con el rango todavía sin confirmar no hay nada que guardar.
    if (rows.length > 0 || coveredTo >= range.from) {
      inserted += saveFundingBatch(deps.cache, symbol, rows, { from: range.from, to: coveredTo });
    }
    if (isLast) break;
    cursor = last.fundingTime + 1;
  }
  return { inserted, requests };
}

/** Sincroniza un par y arma su resumen. */
async function syncSymbol(deps: FundingSyncDeps, symbol: string, request: FundingSyncRequest): Promise<FundingSeriesSummary> {
  let newRows = 0;
  let requests = 0;
  for (const range of fundingMissingRanges(deps.cache, symbol, request.from, request.to)) {
    const result = await syncRange(deps, symbol, range);
    newRows += result.inserted;
    requests += result.requests;
  }
  const covered = fundingCoverage(deps.cache, symbol);
  const loaded = covered === null ? { rows: [], gaps: [] } : loadFunding(deps.cache, symbol, covered.from, covered.to, deps.maxGapMs);
  return {
    symbol,
    newRows,
    totalRows: loaded.rows.length,
    from: covered === null ? null : new Date(covered.from).toISOString(),
    to: covered === null ? null : new Date(covered.to).toISOString(),
    gaps: loaded.gaps.length,
    requests,
  };
}

/** Baja de `exchangeInfo` los filtros de los pares y los guarda con el momento de la lectura. */
async function syncFilters(deps: FundingSyncDeps, symbols: readonly string[]): Promise<void> {
  const filters = await deps.adapter.getExchangeInfo(symbols);
  const fetchedAt = deps.now();
  for (const symbol of symbols) {
    const found = filters.get(symbol);
    if (found === undefined) {
      deps.logger.warn({ symbol }, 'symbol_filters_missing');
      continue;
    }
    saveSymbolFilters(deps.cache, found, fetchedAt);
  }
  deps.logger.info({ symbols, fetchedAt: new Date(fetchedAt).toISOString() }, 'symbol_filters_saved');
}

/**
 * Baja de Binance el funding que falta en la caché para cada par (un par y un pedido a la vez) y, al final, los filtros de los pares.
 * Repetirlo solo pide lo que falta, antes y después de la cobertura. Registra un resumen por par.
 * @throws Error si el adaptador falla; lo ya guardado (y su cobertura parcial) se conserva y la próxima corrida sigue desde ahí.
 */
export async function syncFunding(deps: FundingSyncDeps, request: FundingSyncRequest): Promise<FundingSeriesSummary[]> {
  const summaries: FundingSeriesSummary[] = [];
  for (const symbol of request.symbols) {
    const summary = await syncSymbol(deps, symbol, request);
    deps.logger.info(summary, 'funding_sync_series');
    summaries.push(summary);
  }
  await syncFilters(deps, request.symbols);
  return summaries;
}
