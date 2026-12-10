// Caché local de velas cerradas en SQLite (archivo `data/candles/candles.db`) para el backtest: abrir y crear el esquema
// (velas, huecos, y las tablas de funding y filtros de par que usa `funding-cache.ts`),
// guardar por lotes, calcular qué rangos faltan, registrar huecos reales de Binance y leer velas con `loadCandles`.
// No usa red. Los tiempos son ms UTC; un rango de `open_time` es siempre inclusivo y alineado a la grilla de la temporalidad.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { INTERVAL_MS, type Candle, type Interval, type SeriesKey } from '../exchange/types.js';

/** Base SQLite abierta de la caché. */
export type CandleCache = Database.Database;

/** Rango inclusivo de `open_time` (ms UTC), alineado a la grilla de la temporalidad. */
export interface OpenTimeRange {
  from: number;
  to: number;
}

/**
 * Tipo de un rango sin velas que ya no se vuelve a pedir:
 * `gap` es un hueco real de Binance (salto entre velas); `listing` es el inicio del histórico del par.
 */
export type GapKind = 'gap' | 'listing';

/** Rango sin velas confirmado por Binance. */
export interface GapRange extends OpenTimeRange {
  kind: GapKind;
}

/** Lo que se guarda de una vez: velas y huecos nuevos, en una sola transacción. */
export interface CandleBatch {
  candles: readonly Candle[];
  gaps: readonly (GapRange & SeriesKey)[];
}

/** El rango pedido tiene velas sin descargar ni registradas como hueco. */
export class MissingCandlesError extends Error {
  constructor(
    readonly key: SeriesKey,
    readonly missing: readonly OpenTimeRange[],
  ) {
    const shown = missing
      .slice(0, 5)
      .map((r) => `${new Date(r.from).toISOString()} a ${new Date(r.to).toISOString()}`)
      .join('; ');
    const firstMissingDay = new Date(missing[0]?.from ?? 0).toISOString().slice(0, 10);
    const more = missing.length > 5 ? ` (y ${missing.length - 5} rangos más)` : '';
    super(
      `Faltan velas de ${key.symbol} ${key.interval} en la caché: ${shown}${more}. Para descargarlas corré: ` +
        `pnpm candles:sync --symbol ${key.symbol} --interval ${key.interval} --from ${firstMissingDay}`,
    );
    this.name = 'MissingCandlesError';
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS candles (
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  open_time INTEGER NOT NULL,
  close_time INTEGER NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  volume REAL NOT NULL,
  quote_volume REAL NOT NULL,
  trades INTEGER NOT NULL,
  PRIMARY KEY (symbol, interval, open_time)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS gaps (
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  from_open_time INTEGER NOT NULL,
  to_open_time INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('gap', 'listing')),
  PRIMARY KEY (symbol, interval, from_open_time)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS funding_rates (
  symbol TEXT NOT NULL,
  funding_time INTEGER NOT NULL,
  funding_rate REAL NOT NULL,
  mark_price REAL,
  PRIMARY KEY (symbol, funding_time)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS funding_coverage (
  symbol TEXT PRIMARY KEY,
  from_time INTEGER NOT NULL,
  to_time INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS symbol_filters (
  symbol TEXT PRIMARY KEY,
  tick_size REAL NOT NULL,
  tick_decimals INTEGER NOT NULL,
  step_size REAL NOT NULL,
  step_decimals INTEGER NOT NULL,
  min_qty REAL NOT NULL,
  min_notional REAL NOT NULL,
  fetched_at INTEGER NOT NULL
) WITHOUT ROWID;
`;

/**
 * Abre (y crea si falta, con su carpeta) la base de la caché y su esquema. `':memory:'` abre una base temporal.
 * Es un archivo local: no usa Drizzle ni migraciones.
 */
export function openCandleCache(path: string): CandleCache {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec(SCHEMA);
  return db;
}

/**
 * Primera y última `open_time` de la grilla que caen dentro de [fromMs, toMs] con la vela entera cerrada
 * (`closeTime <= toMs`). Devuelve null si no entra ninguna vela.
 */
export function alignRange(interval: Interval, fromMs: number, toMs: number): OpenTimeRange | null {
  const step = INTERVAL_MS[interval];
  const from = Math.ceil(fromMs / step) * step;
  const to = Math.floor((toMs - step + 1) / step) * step;
  return from <= to ? { from, to } : null;
}

const INSERT_CANDLE = `
INSERT INTO candles (symbol, interval, open_time, close_time, open, high, low, close, volume, quote_volume, trades)
VALUES (@symbol, @interval, @openTime, @closeTime, @open, @high, @low, @close, @volume, @quoteVolume, @trades)
ON CONFLICT DO NOTHING`;

const INSERT_GAP = `
INSERT INTO gaps (symbol, interval, from_open_time, to_open_time, kind)
VALUES (@symbol, @interval, @from, @to, @kind)
ON CONFLICT DO NOTHING`;

/**
 * Un `listing` solo puede estar antes de la primera vela de la serie: si aparecieron velas antes (se extendió `--from`
 * hacia atrás), pasa a `gap`. Después une los `gap` que se superponen o son contiguos, para que quede un solo rango.
 */
function normalizeGaps(cache: CandleCache, key: SeriesKey): void {
  const firstCandle = cache
    .prepare('SELECT MIN(open_time) FROM candles WHERE symbol = ? AND interval = ?')
    .pluck()
    .get(key.symbol, key.interval) as number | null; // MIN de INTEGER: número o NULL si no hay velas
  if (firstCandle !== null) {
    cache
      .prepare("UPDATE gaps SET kind = 'gap' WHERE symbol = ? AND interval = ? AND kind = 'listing' AND from_open_time > ?")
      .run(key.symbol, key.interval, firstCandle);
  }
  const step = INTERVAL_MS[key.interval];
  const rows = cache
    .prepare(
      `SELECT from_open_time AS "from", to_open_time AS "to" FROM gaps
       WHERE symbol = ? AND interval = ? AND kind = 'gap' ORDER BY from_open_time`,
    )
    .all(key.symbol, key.interval) as OpenTimeRange[]; // columnas con alias "from"/"to", ambas INTEGER NOT NULL
  const merged: OpenTimeRange[] = [];
  for (const row of rows) {
    const last = merged[merged.length - 1];
    if (last !== undefined && row.from <= last.to + step) last.to = Math.max(last.to, row.to);
    else merged.push({ ...row });
  }
  if (merged.length === rows.length) return;
  cache.prepare("DELETE FROM gaps WHERE symbol = ? AND interval = ? AND kind = 'gap'").run(key.symbol, key.interval);
  const insert = cache.prepare(INSERT_GAP);
  for (const gap of merged) insert.run({ ...key, ...gap, kind: 'gap' });
}

/**
 * Guarda un lote de velas y huecos en una sola transacción. Repetirlo no duplica (`ON CONFLICT DO NOTHING`:
 * una vela cerrada no cambia). En la misma transacción reclasifica y une los huecos de las series tocadas
 * (ver `normalizeGaps`). Devuelve cuántas velas eran nuevas.
 */
export function saveBatch(cache: CandleCache, batch: CandleBatch): number {
  const insertCandle = cache.prepare(INSERT_CANDLE);
  const insertGap = cache.prepare(INSERT_GAP);
  const run = cache.transaction((): number => {
    let inserted = 0;
    const touched = new Map<string, SeriesKey>();
    for (const candle of batch.candles) {
      inserted += insertCandle.run(candle).changes;
      touched.set(`${candle.symbol}|${candle.interval}`, { symbol: candle.symbol, interval: candle.interval });
    }
    for (const gap of batch.gaps) {
      insertGap.run(gap);
      touched.set(`${gap.symbol}|${gap.interval}`, { symbol: gap.symbol, interval: gap.interval });
    }
    for (const key of touched.values()) normalizeGaps(cache, key);
    return inserted;
  });
  return run();
}

function gapsOverlapping(cache: CandleCache, key: SeriesKey, range: OpenTimeRange): GapRange[] {
  return cache
    .prepare(
      `SELECT from_open_time AS "from", to_open_time AS "to", kind FROM gaps
       WHERE symbol = ? AND interval = ? AND from_open_time <= ? AND to_open_time >= ?
       ORDER BY from_open_time`,
    )
    .all(key.symbol, key.interval, range.to, range.from) as GapRange[]; // columnas con alias "from"/"to"/kind; kind solo admite 'gap' o 'listing' (CHECK)
}

/**
 * Rangos de la grilla entre `fromMs` y `toMs` que no están ni como vela ni dentro de un hueco registrado,
 * en orden y con los contiguos unidos.
 */
export function missingRanges(cache: CandleCache, key: SeriesKey, fromMs: number, toMs: number): OpenTimeRange[] {
  const aligned = alignRange(key.interval, fromMs, toMs);
  if (aligned === null) return [];
  const step = INTERVAL_MS[key.interval];
  const stored = new Set(
    cache
      .prepare('SELECT open_time FROM candles WHERE symbol = ? AND interval = ? AND open_time BETWEEN ? AND ?')
      .pluck()
      .all(key.symbol, key.interval, aligned.from, aligned.to) as number[], // pluck de open_time: INTEGER NOT NULL
  );
  const gaps = gapsOverlapping(cache, key, aligned);
  const missing: OpenTimeRange[] = [];
  let gapIndex = 0;
  for (let t = aligned.from; t <= aligned.to; t += step) {
    while (gapIndex < gaps.length && (gaps[gapIndex]?.to ?? Infinity) < t) gapIndex += 1;
    const gap = gaps[gapIndex];
    if (stored.has(t) || (gap !== undefined && gap.from <= t)) continue;
    const last = missing[missing.length - 1];
    if (last !== undefined && last.to === t - step) last.to = t;
    else missing.push({ from: t, to: t });
  }
  return missing;
}

/** Si la serie tiene alguna vela guardada antes de `openTime`. */
export function hasCandleBefore(cache: CandleCache, key: SeriesKey, openTime: number): boolean {
  const row = cache
    .prepare('SELECT 1 FROM candles WHERE symbol = ? AND interval = ? AND open_time < ? LIMIT 1')
    .get(key.symbol, key.interval, openTime);
  return row !== undefined;
}

/** Estado de una serie en la caché. */
export interface SeriesStats {
  totalCandles: number;
  /** Primera y última `open_time` guardadas; null si no hay velas. */
  firstOpenTime: number | null;
  lastOpenTime: number | null;
  /** Huecos reales de Binance registrados (el inicio del histórico no cuenta). */
  gapCount: number;
}

/** Cuántas velas hay, qué rango cubren y cuántos huecos reales hay registrados en una serie. */
export function seriesStats(cache: CandleCache, key: SeriesKey): SeriesStats {
  const candles = cache
    .prepare(
      'SELECT COUNT(*) AS total, MIN(open_time) AS first, MAX(open_time) AS last FROM candles WHERE symbol = ? AND interval = ?',
    )
    .get(key.symbol, key.interval) as { total: number; first: number | null; last: number | null }; // agregados sin GROUP BY: siempre una fila
  const gaps = cache
    .prepare("SELECT COUNT(*) FROM gaps WHERE symbol = ? AND interval = ? AND kind = 'gap'")
    .pluck()
    .get(key.symbol, key.interval) as number; // COUNT(*): siempre un entero
  return { totalCandles: candles.total, firstOpenTime: candles.first, lastOpenTime: candles.last, gapCount: gaps };
}

/** Lo que lee el backtest: las velas y los huecos reales ya registrados dentro del rango. */
export interface LoadedCandles {
  /** Velas cerradas, ascendentes por `openTime`. */
  candles: Candle[];
  /** Rangos sin velas que Binance no tiene (huecos o inicio del histórico). El backtest decide qué hacer con ellos. */
  gaps: GapRange[];
}

/**
 * Lee de la caché las velas de una serie entre `fromMs` y `toMs` (ms UTC; solo velas cerradas dentro del rango).
 * Los huecos registrados de Binance no fallan: vuelven en `gaps`, para que quien llama los informe.
 * @throws MissingCandlesError si hay velas sin descargar y sin registrar como hueco (dice dónde).
 */
export function loadCandles(
  cache: CandleCache,
  symbol: string,
  interval: Interval,
  fromMs: number,
  toMs: number,
): LoadedCandles {
  const key: SeriesKey = { symbol, interval };
  const aligned = alignRange(interval, fromMs, toMs);
  if (aligned === null) return { candles: [], gaps: [] };
  const missing = missingRanges(cache, key, fromMs, toMs);
  if (missing.length > 0) throw new MissingCandlesError(key, missing);
  const candles = cache
    .prepare(
      `SELECT symbol, interval, open_time AS openTime, close_time AS closeTime, open, high, low, close,
              volume, quote_volume AS quoteVolume, trades
       FROM candles WHERE symbol = ? AND interval = ? AND open_time BETWEEN ? AND ? ORDER BY open_time`,
    )
    .all(symbol, interval, aligned.from, aligned.to) as Candle[]; // los alias coinciden con Candle; interval solo se escribe desde un Interval
  return { candles, gaps: gapsOverlapping(cache, key, aligned) };
}
