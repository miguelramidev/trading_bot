// Tests de la caché de funding y de filtros de par (funding-cache.ts) sobre SQLite en memoria: guardado idempotente con cobertura,
// rangos faltantes, lectura con huecos (9 h de tolerancia), errores con el comando que lo arregla, filtros y apertura de una caché vieja.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FundingRateRow, SymbolFilters } from '../exchange/types.js';
import { openCandleCache, type CandleCache } from './candle-cache.js';
import {
  fundingCoverage,
  fundingMissingRanges,
  loadFunding,
  loadSymbolFilters,
  MissingFiltersError,
  MissingFundingError,
  saveFundingBatch,
  saveSymbolFilters,
} from './funding-cache.js';

const H = 60 * 60 * 1000;
const T0 = Date.UTC(2024, 0, 1);
const SYMBOL = 'SOLUSDT';

function row(hours: number, rate = 0.0001, markPrice: number | null = 100, symbol = SYMBOL): FundingRateRow {
  return { symbol, fundingTime: T0 + hours * H, fundingRate: rate, markPrice };
}

let cache: CandleCache;
beforeEach(() => {
  cache = openCandleCache(':memory:');
});
afterEach(() => {
  cache.close();
});

describe('saveFundingBatch y fundingCoverage', () => {
  it('guarda las filas y fija la cobertura', () => {
    expect(fundingCoverage(cache, SYMBOL)).toBeNull();
    const inserted = saveFundingBatch(cache, SYMBOL, [row(0), row(8), row(16)], { from: T0, to: T0 + 16 * H });
    expect(inserted).toBe(3);
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: T0, to: T0 + 16 * H });
  });

  it('repetir el mismo lote no duplica filas ni cambia la cobertura', () => {
    const rows = [row(0), row(8)];
    saveFundingBatch(cache, SYMBOL, rows, { from: T0, to: T0 + 8 * H });
    expect(saveFundingBatch(cache, SYMBOL, rows, { from: T0, to: T0 + 8 * H })).toBe(0);
    expect(loadFunding(cache, SYMBOL, T0, T0 + 8 * H).rows).toHaveLength(2);
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: T0, to: T0 + 8 * H });
  });

  it('un cobro ya guardado no se pisa con otro valor', () => {
    saveFundingBatch(cache, SYMBOL, [row(0, 0.0001)], { from: T0, to: T0 });
    saveFundingBatch(cache, SYMBOL, [row(0, 0.5)], { from: T0, to: T0 });
    expect(loadFunding(cache, SYMBOL, T0, T0).rows[0]?.fundingRate).toBe(0.0001);
  });

  it('una cobertura contigua o solapada se une en un solo rango', () => {
    saveFundingBatch(cache, SYMBOL, [row(8)], { from: T0 + 8 * H, to: T0 + 16 * H });
    saveFundingBatch(cache, SYMBOL, [row(0)], { from: T0, to: T0 + 8 * H - 1 }); // pegada por atrás
    saveFundingBatch(cache, SYMBOL, [row(24)], { from: T0 + 16 * H + 1, to: T0 + 24 * H }); // pegada por delante
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: T0, to: T0 + 24 * H });
  });

  it('una cobertura separada guarda las filas pero deja la cobertura como estaba', () => {
    saveFundingBatch(cache, SYMBOL, [row(80)], { from: T0 + 80 * H, to: T0 + 90 * H });
    const inserted = saveFundingBatch(cache, SYMBOL, [row(0), row(8)], { from: T0, to: T0 + 8 * H });
    expect(inserted).toBe(2);
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: T0 + 80 * H, to: T0 + 90 * H });
    // las filas están: al extender la cobertura a mano se leen
    saveFundingBatch(cache, SYMBOL, [], { from: T0, to: T0 + 80 * H - 1 });
    expect(loadFunding(cache, SYMBOL, T0, T0 + 8 * H).rows).toHaveLength(2);
  });

  it('la cobertura es por par', () => {
    saveFundingBatch(cache, SYMBOL, [row(0)], { from: T0, to: T0 + 8 * H });
    expect(fundingCoverage(cache, 'BTCUSDT')).toBeNull();
  });
});

describe('fundingMissingRanges', () => {
  it('sin cobertura falta todo el rango', () => {
    expect(fundingMissingRanges(cache, SYMBOL, T0, T0 + 10 * H)).toEqual([{ from: T0, to: T0 + 10 * H }]);
  });

  it('un rango dentro de la cobertura no pide nada', () => {
    saveFundingBatch(cache, SYMBOL, [], { from: T0, to: T0 + 100 * H });
    expect(fundingMissingRanges(cache, SYMBOL, T0 + 10 * H, T0 + 50 * H)).toEqual([]);
    expect(fundingMissingRanges(cache, SYMBOL, T0, T0 + 100 * H)).toEqual([]);
  });

  it('pide solo lo anterior y lo posterior a la cobertura, pegado a ella', () => {
    saveFundingBatch(cache, SYMBOL, [], { from: T0 + 50 * H, to: T0 + 100 * H });
    expect(fundingMissingRanges(cache, SYMBOL, T0, T0 + 120 * H)).toEqual([
      { from: T0, to: T0 + 50 * H - 1 },
      { from: T0 + 100 * H + 1, to: T0 + 120 * H },
    ]);
  });

  it('un pedido del todo antes de la cobertura llega hasta ella para no dejar dos rangos', () => {
    saveFundingBatch(cache, SYMBOL, [], { from: T0 + 50 * H, to: T0 + 100 * H });
    expect(fundingMissingRanges(cache, SYMBOL, T0, T0 + 10 * H)).toEqual([{ from: T0, to: T0 + 50 * H - 1 }]);
  });

  it('un pedido del todo después de la cobertura arranca donde ella termina', () => {
    saveFundingBatch(cache, SYMBOL, [], { from: T0, to: T0 + 10 * H });
    expect(fundingMissingRanges(cache, SYMBOL, T0 + 50 * H, T0 + 60 * H)).toEqual([{ from: T0 + 10 * H + 1, to: T0 + 60 * H }]);
  });
});

describe('loadFunding', () => {
  it('devuelve los cobros del rango en orden ascendente, sin los de afuera', () => {
    saveFundingBatch(cache, SYMBOL, [row(16, 0.3), row(0, 0.1), row(8, 0.2), row(24, 0.4)], { from: T0, to: T0 + 24 * H });
    const { rows, gaps } = loadFunding(cache, SYMBOL, T0 + 8 * H, T0 + 16 * H);
    expect(rows.map((r) => r.fundingRate)).toEqual([0.2, 0.3]);
    expect(rows[0]).toEqual({ symbol: SYMBOL, fundingTime: T0 + 8 * H, fundingRate: 0.2, markPrice: 100 });
    expect(gaps).toEqual([]);
  });

  it('no mezcla cobros de otro par', () => {
    saveFundingBatch(cache, SYMBOL, [row(0)], { from: T0, to: T0 });
    saveFundingBatch(cache, 'BTCUSDT', [row(0, 0.9, 5, 'BTCUSDT')], { from: T0, to: T0 });
    expect(loadFunding(cache, SYMBOL, T0, T0).rows).toHaveLength(1);
    expect(loadFunding(cache, SYMBOL, T0, T0).rows[0]?.symbol).toBe(SYMBOL);
  });

  it('un markPrice NULL vuelve como null y uno con valor, como número', () => {
    saveFundingBatch(cache, SYMBOL, [row(0, 0.0001, null), row(8, 0.0001, 62.15)], { from: T0, to: T0 + 8 * H });
    const { rows } = loadFunding(cache, SYMBOL, T0, T0 + 8 * H);
    expect(rows[0]?.markPrice).toBeNull();
    expect(rows[1]?.markPrice).toBe(62.15);
  });

  it('un funding negativo se conserva con su signo', () => {
    saveFundingBatch(cache, SYMBOL, [row(0, -0.0000523)], { from: T0, to: T0 });
    expect(loadFunding(cache, SYMBOL, T0, T0).rows[0]?.fundingRate).toBe(-0.0000523);
  });

  it('sin cobertura lanza MissingFundingError con el comando pnpm funding:sync', () => {
    const attempt = (): unknown => loadFunding(cache, SYMBOL, T0, T0 + 8 * H);
    expect(attempt).toThrow(MissingFundingError);
    expect(attempt).toThrow(/pnpm funding:sync --from 2024-01-01/);
    expect(attempt).toThrow(/SOLUSDT/);
  });

  it('un rango que se sale de la cobertura (antes o después) lanza MissingFundingError', () => {
    saveFundingBatch(cache, SYMBOL, [row(8)], { from: T0 + 8 * H, to: T0 + 16 * H });
    expect(() => loadFunding(cache, SYMBOL, T0, T0 + 16 * H)).toThrow(MissingFundingError);
    expect(() => loadFunding(cache, SYMBOL, T0 + 8 * H, T0 + 24 * H)).toThrow(MissingFundingError);
  });

  it('el error de falta de funding trae el rango que falta', () => {
    saveFundingBatch(cache, SYMBOL, [], { from: T0 + 8 * H, to: T0 + 16 * H });
    try {
      loadFunding(cache, SYMBOL, T0, T0 + 24 * H);
      expect.unreachable('tenía que lanzar');
    } catch (error) {
      expect(error).toBeInstanceOf(MissingFundingError);
      expect((error as MissingFundingError).range).toEqual({ from: T0, to: T0 + 24 * H });
    }
  });
});

describe('loadFunding: huecos', () => {
  function save(rows: FundingRateRow[]): void {
    const last = rows[rows.length - 1];
    saveFundingBatch(cache, SYMBOL, rows, { from: T0, to: last?.fundingTime ?? T0 });
  }

  it('una separación de más de 9 h entre cobros aparece en gaps', () => {
    const rows = [row(0), { ...row(0), fundingTime: T0 + 9 * H + 1 }];
    save(rows);
    expect(loadFunding(cache, SYMBOL, T0, T0 + 9 * H + 1).gaps).toEqual([{ from: T0, to: T0 + 9 * H + 1 }]);
  });

  it('una separación de exactamente 9 h no es hueco', () => {
    save([row(0), row(9)]);
    expect(loadFunding(cache, SYMBOL, T0, T0 + 9 * H).gaps).toEqual([]);
  });

  it('cobros cada 8 h y cada 4 h no tienen huecos', () => {
    save([row(0), row(4), row(8), row(16), row(24)]);
    expect(loadFunding(cache, SYMBOL, T0, T0 + 24 * H).gaps).toEqual([]);
  });

  it('respeta un maxGapMs propio', () => {
    save([row(0), row(8)]);
    expect(loadFunding(cache, SYMBOL, T0, T0 + 8 * H, 7 * H).gaps).toEqual([{ from: T0, to: T0 + 8 * H }]);
    expect(loadFunding(cache, SYMBOL, T0, T0 + 8 * H, 8 * H).gaps).toEqual([]);
  });

  it('con un solo cobro o ninguno no hay huecos', () => {
    save([row(0)]);
    expect(loadFunding(cache, SYMBOL, T0, T0).gaps).toEqual([]);
  });

  it('un hueco en el medio se informa y el resto de las filas se devuelve igual', () => {
    save([row(0), row(8), row(40), row(48)]);
    const { rows, gaps } = loadFunding(cache, SYMBOL, T0, T0 + 48 * H);
    expect(rows).toHaveLength(4);
    expect(gaps).toEqual([{ from: T0 + 8 * H, to: T0 + 40 * H }]);
  });
});

describe('loadFunding: huecos en los bordes del rango y rango sin cobros', () => {
  it('cobertura de 100 h con el primer cobro a las 90 h reporta hueco desde from hasta el primer cobro', () => {
    saveFundingBatch(cache, SYMBOL, [row(90), row(98)], { from: T0, to: T0 + 100 * H });
    const { rows, gaps } = loadFunding(cache, SYMBOL, T0, T0 + 100 * H);
    expect(rows.map((r) => r.fundingTime)).toEqual([T0 + 90 * H, T0 + 98 * H]);
    expect(gaps).toEqual([{ from: T0, to: T0 + 90 * H }]);
  });

  it('cobertura de 100 h con el último cobro a las 8 h reporta hueco desde el último cobro hasta to', () => {
    saveFundingBatch(cache, SYMBOL, [row(0), row(8)], { from: T0, to: T0 + 100 * H });
    expect(loadFunding(cache, SYMBOL, T0, T0 + 100 * H).gaps).toEqual([{ from: T0 + 8 * H, to: T0 + 100 * H }]);
  });

  it('cobertura declarada sin ninguna fila devuelve lista vacía y un único hueco con todo el rango', () => {
    saveFundingBatch(cache, SYMBOL, [], { from: T0, to: T0 + 1000 * H });
    expect(loadFunding(cache, SYMBOL, T0, T0 + 1000 * H)).toEqual({ rows: [], gaps: [{ from: T0, to: T0 + 1000 * H }] });
  });

  it('una distancia al principio y al final exactamente igual a maxGapMs no es hueco', () => {
    saveFundingBatch(cache, SYMBOL, [row(9), row(17)], { from: T0, to: T0 + 26 * H });
    expect(loadFunding(cache, SYMBOL, T0, T0 + 26 * H).gaps).toEqual([]); // 9 h al principio, 9 h al final, 8 h en el medio
  });

  it('una distancia de 1 ms más que maxGapMs en los bordes sí es hueco', () => {
    saveFundingBatch(cache, SYMBOL, [row(9), row(17)], { from: T0 - 1, to: T0 + 26 * H + 1 });
    expect(loadFunding(cache, SYMBOL, T0 - 1, T0 + 26 * H + 1).gaps).toEqual([
      { from: T0 - 1, to: T0 + 9 * H },
      { from: T0 + 17 * H, to: T0 + 26 * H + 1 },
    ]);
  });
});

describe('filtros de par', () => {
  const filters: SymbolFilters = {
    symbol: SYMBOL,
    tickSize: 0.001,
    tickDecimals: 3,
    stepSize: 1,
    stepDecimals: 0,
    minQty: 1,
    minNotional: 5,
  };

  it('guarda y lee los filtros con el momento en que se bajaron', () => {
    saveSymbolFilters(cache, filters, 1_700_000_000_000);
    expect(loadSymbolFilters(cache, SYMBOL)).toEqual({ filters, fetchedAt: 1_700_000_000_000 });
  });

  it('guardar de nuevo reemplaza los filtros y el momento', () => {
    saveSymbolFilters(cache, filters, 1_000);
    saveSymbolFilters(cache, { ...filters, tickSize: 0.01, tickDecimals: 2, minNotional: 10 }, 2_000);
    const loaded = loadSymbolFilters(cache, SYMBOL);
    expect(loaded.fetchedAt).toBe(2_000);
    expect(loaded.filters).toEqual({ ...filters, tickSize: 0.01, tickDecimals: 2, minNotional: 10 });
    expect(cache.prepare('SELECT COUNT(*) FROM symbol_filters').pluck().get()).toBe(1);
  });

  it('un par sin filtros guardados lanza MissingFiltersError con el comando que los baja', () => {
    saveSymbolFilters(cache, filters, 1_000);
    expect(() => loadSymbolFilters(cache, 'BTCUSDT')).toThrow(MissingFiltersError);
    expect(() => loadSymbolFilters(cache, 'BTCUSDT')).toThrow(/pnpm funding:sync/);
    expect(() => loadSymbolFilters(cache, 'BTCUSDT')).toThrow(/BTCUSDT/);
  });
});

describe('caché vieja (solo velas y huecos)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'funding-cache-test-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('se abre sin perder velas ni huecos y suma las tablas nuevas', () => {
    const path = join(dir, 'old.db');
    const old = new Database(path);
    old.exec(`
      CREATE TABLE candles (
        symbol TEXT NOT NULL, interval TEXT NOT NULL, open_time INTEGER NOT NULL, close_time INTEGER NOT NULL,
        open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL,
        volume REAL NOT NULL, quote_volume REAL NOT NULL, trades INTEGER NOT NULL,
        PRIMARY KEY (symbol, interval, open_time)
      ) WITHOUT ROWID;
      CREATE TABLE gaps (
        symbol TEXT NOT NULL, interval TEXT NOT NULL, from_open_time INTEGER NOT NULL, to_open_time INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('gap', 'listing')), PRIMARY KEY (symbol, interval, from_open_time)
      ) WITHOUT ROWID;
      INSERT INTO candles VALUES ('SOLUSDT', '1h', ${T0}, ${T0 + H - 1}, 1, 2, 0.5, 1.5, 10, 1000, 5);
      INSERT INTO gaps VALUES ('SOLUSDT', '1h', ${T0 + 5 * H}, ${T0 + 6 * H}, 'gap');
    `);
    old.close();

    const reopened = openCandleCache(path);
    try {
      expect(reopened.prepare('SELECT COUNT(*) FROM candles').pluck().get()).toBe(1);
      expect(reopened.prepare('SELECT COUNT(*) FROM gaps').pluck().get()).toBe(1);
      expect(fundingCoverage(reopened, SYMBOL)).toBeNull();
      saveFundingBatch(reopened, SYMBOL, [row(0)], { from: T0, to: T0 });
      saveSymbolFilters(reopened, { symbol: SYMBOL, tickSize: 0.01, tickDecimals: 2, stepSize: 1, stepDecimals: 0, minQty: 1, minNotional: 5 }, 1);
      expect(loadFunding(reopened, SYMBOL, T0, T0).rows).toHaveLength(1);
      expect(loadSymbolFilters(reopened, SYMBOL).fetchedAt).toBe(1);
    } finally {
      reopened.close();
    }
  });

  it('abrir dos veces la misma base no falla ni pierde funding guardado', () => {
    const path = join(dir, 'twice.db');
    const first = openCandleCache(path);
    saveFundingBatch(first, SYMBOL, [row(0)], { from: T0, to: T0 });
    first.close();
    const second = openCandleCache(path);
    try {
      expect(loadFunding(second, SYMBOL, T0, T0).rows).toHaveLength(1);
    } finally {
      second.close();
    }
  });
});
