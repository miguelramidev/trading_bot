// Funding histórico y filtros de par en la caché local de SQLite (`candle-cache.ts` crea las tablas): guardar por lotes con la
// cobertura ya descargada, calcular qué falta, leer con huecos y guardar/leer los filtros del par. No usa red. Los tiempos son ms UTC.
import { defaultCandleCacheConfig } from '../config/candle-cache.js';
import type { FundingRateRow, SymbolFilters } from '../exchange/types.js';
import type { CandleCache, OpenTimeRange } from './candle-cache.js';

/** Rango de funding no descargado. El mensaje nombra el comando que lo baja. */
export class MissingFundingError extends Error {
  constructor(
    readonly symbol: string,
    readonly range: OpenTimeRange,
  ) {
    super(
      `Falta funding de ${symbol} entre ${new Date(range.from).toISOString()} y ${new Date(range.to).toISOString()}. ` +
        `Corré pnpm funding:sync --from ${new Date(range.from).toISOString().slice(0, 10)} para descargarlo.`,
    );
    this.name = 'MissingFundingError';
  }
}

/** No hay filtros guardados del par. El mensaje nombra el comando que los baja. */
export class MissingFiltersError extends Error {
  constructor(readonly symbol: string) {
    super(`Faltan los filtros de ${symbol} en la caché. Corré pnpm funding:sync --from <AAAA-MM-DD> --symbol ${symbol} para descargarlos.`);
    this.name = 'MissingFiltersError';
  }
}

/** Dos cobros seguidos separados por más de `maxFundingGapMs`: de `from` (último cobro) a `to` (siguiente). Ahí no se cobró funding. */
export type FundingGap = OpenTimeRange;

/** Lo que lee el backtest: los cobros del rango (ascendentes) y los huecos dentro de ellos. */
export interface LoadedFunding {
  rows: FundingRateRow[];
  gaps: FundingGap[];
}

/** Rango de `funding_time` ya descargado de un par (un solo rango contiguo), o null si no hay. */
export function fundingCoverage(cache: CandleCache, symbol: string): OpenTimeRange | null {
  const row = cache.prepare('SELECT from_time AS "from", to_time AS "to" FROM funding_coverage WHERE symbol = ?').get(symbol) as
    | OpenTimeRange
    | undefined; // alias "from"/"to", ambas INTEGER NOT NULL
  return row ?? null;
}

const INSERT_FUNDING = `
INSERT INTO funding_rates (symbol, funding_time, funding_rate, mark_price)
VALUES (@symbol, @fundingTime, @fundingRate, @markPrice)
ON CONFLICT DO NOTHING`;

const UPSERT_COVERAGE = `
INSERT INTO funding_coverage (symbol, from_time, to_time) VALUES (?, ?, ?)
ON CONFLICT (symbol) DO UPDATE SET from_time = excluded.from_time, to_time = excluded.to_time`;

/**
 * Cobertura resultante de sumar `covered` a la existente, o null si no se puede (queda separada y habría dos rangos).
 * Sin cobertura previa, `covered` es la nueva.
 */
function mergeCoverage(existing: OpenTimeRange | null, covered: OpenTimeRange): OpenTimeRange | null {
  if (existing === null) return covered;
  if (covered.to < existing.from - 1 || covered.from > existing.to + 1) return null;
  return { from: Math.min(existing.from, covered.from), to: Math.max(existing.to, covered.to) };
}

/**
 * Guarda las filas y extiende la cobertura con `covered`, en una sola transacción. Repetirlo no duplica (`ON CONFLICT DO NOTHING`).
 * Si `covered` queda separada de la cobertura actual (una descarga hacia atrás a medias), las filas se guardan y la cobertura
 * no cambia: el próximo sync vuelve a pedir ese tramo. Devuelve cuántas filas eran nuevas.
 */
export function saveFundingBatch(cache: CandleCache, symbol: string, rows: readonly FundingRateRow[], covered: OpenTimeRange): number {
  const insert = cache.prepare(INSERT_FUNDING);
  const run = cache.transaction((): number => {
    let inserted = 0;
    for (const row of rows) inserted += insert.run(row).changes;
    const merged = mergeCoverage(fundingCoverage(cache, symbol), covered);
    if (merged !== null) cache.prepare(UPSERT_COVERAGE).run(symbol, merged.from, merged.to);
    return inserted;
  });
  return run();
}

/**
 * Rangos de `funding_time` entre `from` y `to` que faltan: cero, uno o dos, siempre pegados a la cobertura para que siga siendo
 * un solo rango (si el pedido queda del todo antes o después, el rango llega hasta la cobertura).
 */
export function fundingMissingRanges(cache: CandleCache, symbol: string, from: number, to: number): OpenTimeRange[] {
  const covered = fundingCoverage(cache, symbol);
  if (covered === null) return [{ from, to }];
  const missing: OpenTimeRange[] = [];
  if (from < covered.from) missing.push({ from, to: covered.from - 1 });
  if (to > covered.to) missing.push({ from: covered.to + 1, to });
  return missing;
}

/**
 * Huecos de `rows` (ascendentes) dentro de [from, to]: entre cobros seguidos, de `from` al primer cobro y del último a `to`,
 * cuando la separación supera `maxGapMs`. Sin ninguna fila, todo el rango es un solo hueco.
 */
function findFundingGaps(rows: readonly FundingRateRow[], from: number, to: number, maxGapMs: number): FundingGap[] {
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (first === undefined || last === undefined) return [{ from, to }];
  const gaps: FundingGap[] = [];
  if (first.fundingTime - from > maxGapMs) gaps.push({ from, to: first.fundingTime });
  for (let i = 1; i < rows.length; i += 1) {
    const prev = rows[i - 1];
    const next = rows[i];
    if (prev !== undefined && next !== undefined && next.fundingTime - prev.fundingTime > maxGapMs) {
      gaps.push({ from: prev.fundingTime, to: next.fundingTime });
    }
  }
  if (to - last.fundingTime > maxGapMs) gaps.push({ from: last.fundingTime, to });
  return gaps;
}

/**
 * Lee los cobros de funding de un par entre `from` y `to` (inclusivos) y sus huecos (entre cobros, en los bordes o el rango entero si no hay cobros). Un hueco no falla: vuelve en `gaps`.
 * @throws MissingFundingError si el rango no está dentro de la cobertura descargada.
 */
export function loadFunding(
  cache: CandleCache,
  symbol: string,
  from: number,
  to: number,
  maxGapMs: number = defaultCandleCacheConfig.maxFundingGapMs,
): LoadedFunding {
  const missing = fundingMissingRanges(cache, symbol, from, to);
  const first = missing[0];
  const last = missing[missing.length - 1];
  if (first !== undefined && last !== undefined) throw new MissingFundingError(symbol, { from: first.from, to: last.to });
  const rows = cache
    .prepare(
      `SELECT symbol, funding_time AS fundingTime, funding_rate AS fundingRate, mark_price AS markPrice
       FROM funding_rates WHERE symbol = ? AND funding_time BETWEEN ? AND ? ORDER BY funding_time`,
    )
    .all(symbol, from, to) as FundingRateRow[]; // los alias coinciden con FundingRateRow; mark_price NULL llega como null
  return { rows, gaps: findFundingGaps(rows, from, to, maxGapMs) };
}

/** Guarda (o reemplaza) los filtros de un par con el momento (ms UTC) en que se leyeron de `exchangeInfo`. */
export function saveSymbolFilters(cache: CandleCache, filters: SymbolFilters, fetchedAt: number): void {
  cache
    .prepare(
      `INSERT OR REPLACE INTO symbol_filters
         (symbol, tick_size, tick_decimals, step_size, step_decimals, min_qty, min_notional, fetched_at)
       VALUES (@symbol, @tickSize, @tickDecimals, @stepSize, @stepDecimals, @minQty, @minNotional, @fetchedAt)`,
    )
    .run({ ...filters, fetchedAt });
}

/**
 * Lee los filtros guardados de un par y cuándo se bajaron (ms UTC).
 * @throws MissingFiltersError si el par no tiene filtros guardados.
 */
export function loadSymbolFilters(cache: CandleCache, symbol: string): { filters: SymbolFilters; fetchedAt: number } {
  const row = cache
    .prepare(
      `SELECT symbol, tick_size AS tickSize, tick_decimals AS tickDecimals, step_size AS stepSize, step_decimals AS stepDecimals,
              min_qty AS minQty, min_notional AS minNotional, fetched_at AS fetchedAt
       FROM symbol_filters WHERE symbol = ?`,
    )
    .get(symbol) as (SymbolFilters & { fetchedAt: number }) | undefined; // los alias coinciden con SymbolFilters; todas las columnas son NOT NULL
  if (row === undefined) throw new MissingFiltersError(symbol);
  const { fetchedAt, ...filters } = row;
  return { filters, fetchedAt };
}
