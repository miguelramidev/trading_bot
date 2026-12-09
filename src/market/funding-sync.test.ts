// Tests de syncFunding con una caché SQLite en memoria y un adaptador falso: paginación por startTime, tope de limit, idempotencia,
// ampliar el rango hacia atrás y hacia adelante, cortes a mitad, huecos en el resumen y filtros de par.
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { FundingRateRow } from '../exchange/types.js';
import { createFakeExchange } from '../../tests/helpers/fake-exchange.js';
import { openCandleCache, type CandleCache } from './candle-cache.js';
import { fundingCoverage, loadFunding, loadSymbolFilters, MissingFiltersError } from './funding-cache.js';
import { syncFunding, type FundingSyncDeps } from './funding-sync.js';

const H = 60 * 60 * 1000;
const EIGHT_H = 8 * H;
const T0 = Date.UTC(2024, 0, 1);
const SYMBOL = 'SOLUSDT';
const NOW = Date.UTC(2026, 11, 9, 12, 0);

/** Cobro número `index` de la serie sintética: uno cada 8 h desde T0. */
function at(index: number): number {
  return T0 + index * EIGHT_H;
}

function series(count: number, symbol = SYMBOL): FundingRateRow[] {
  return Array.from({ length: count }, (_, i) => ({ symbol, fundingTime: at(i), fundingRate: 0.0001 * (i + 1), markPrice: 100 + i }));
}

interface Call {
  symbol: string;
  startTime: number;
  endTime: number;
  limit: number;
}

/** Adaptador falso: sirve `data` como Binance (filtra por tiempo, corta a `limit`), anota los pedidos y puede fallar en el pedido N. */
function makeAdapter(data: FundingRateRow[], options: { failOnCall?: number } = {}) {
  const calls: Call[] = [];
  const filtersSource = createFakeExchange();
  const adapter: FundingSyncDeps['adapter'] = {
    getExchangeInfo: (symbols) => filtersSource.getExchangeInfo(symbols),
    getFundingRateHistory(symbol, { startTime, endTime, limit }) {
      calls.push({ symbol, startTime, endTime, limit });
      if (calls.length === options.failOnCall) return Promise.reject(new Error('corte de prueba'));
      return Promise.resolve(data.filter((r) => r.symbol === symbol && r.fundingTime >= startTime && r.fundingTime <= endTime).slice(0, limit));
    },
  };
  return { adapter, calls };
}

let cache: CandleCache;
let logger: { info: Mock<FundingSyncDeps['logger']['info']>; warn: Mock<FundingSyncDeps['logger']['warn']> };

beforeEach(() => {
  cache = openCandleCache(':memory:');
  logger = { info: vi.fn<FundingSyncDeps['logger']['info']>(), warn: vi.fn<FundingSyncDeps['logger']['warn']>() };
});
afterEach(() => {
  cache.close();
});

function deps(adapter: FundingSyncDeps['adapter'], overrides: Partial<FundingSyncDeps> = {}): FundingSyncDeps {
  return { adapter, cache, logger, pageSize: 1000, maxGapMs: 9 * H, now: () => NOW, ...overrides };
}

describe('syncFunding: paginación', () => {
  it('pagina por startTime = último + 1 hasta una página corta y cuenta los pedidos', async () => {
    const { adapter, calls } = makeAdapter(series(10));
    const [summary] = await syncFunding(deps(adapter, { pageSize: 4 }), { symbols: [SYMBOL], from: at(0), to: at(9) });
    expect(calls.map((c) => c.startTime)).toEqual([at(0), at(3) + 1, at(7) + 1]);
    expect(calls.every((c) => c.endTime === at(9) && c.limit === 4)).toBe(true);
    expect(summary).toMatchObject({ symbol: SYMBOL, newRows: 10, totalRows: 10, requests: 3, gaps: 0 });
    expect(summary?.from).toBe(new Date(at(0)).toISOString());
    expect(summary?.to).toBe(new Date(at(9)).toISOString());
  });

  it('una página llena cuyo último cobro es el final del rango no pide otra', async () => {
    const { adapter, calls } = makeAdapter(series(10));
    const [summary] = await syncFunding(deps(adapter, { pageSize: 5 }), { symbols: [SYMBOL], from: at(0), to: at(9) });
    expect(calls).toHaveLength(2);
    expect(summary).toMatchObject({ newRows: 10, requests: 2 });
  });

  it('una página llena que no llega al final pide otra, que vuelve vacía', async () => {
    const { adapter, calls } = makeAdapter(series(10));
    const [summary] = await syncFunding(deps(adapter, { pageSize: 5 }), { symbols: [SYMBOL], from: at(0), to: at(9) + 1000 });
    expect(calls).toHaveLength(3);
    expect(calls[2]?.startTime).toBe(at(9) + 1);
    expect(summary).toMatchObject({ newRows: 10, requests: 3 });
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: at(0), to: at(9) + 1000 });
  });

  it('respeta endTime: no guarda cobros posteriores a `to`', async () => {
    const { adapter, calls } = makeAdapter(series(10));
    await syncFunding(deps(adapter, { pageSize: 4 }), { symbols: [SYMBOL], from: at(0), to: at(5) });
    expect(calls.every((c) => c.endTime === at(5))).toBe(true);
    expect(loadFunding(cache, SYMBOL, at(0), at(5)).rows).toHaveLength(6);
    expect(cache.prepare('SELECT COUNT(*) FROM funding_rates').pluck().get()).toBe(6);
  });

  it('descarta filas fuera de [startTime, endTime] aunque el exchange las devuelva', async () => {
    const data = series(6);
    const adapter: FundingSyncDeps['adapter'] = {
      getExchangeInfo: (symbols) => createFakeExchange().getExchangeInfo(symbols),
      getFundingRateHistory: () => Promise.resolve(data), // ignora el rango
    };
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(2), to: at(4) });
    expect(cache.prepare('SELECT COUNT(*) FROM funding_rates').pluck().get()).toBe(3);
  });

  it('nunca pide un limit mayor que 1000 con el pageSize por defecto', async () => {
    const { adapter, calls } = makeAdapter(series(2500));
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: at(2499) });
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...calls.map((c) => c.limit))).toBeLessThanOrEqual(1000);
    expect(loadFunding(cache, SYMBOL, at(0), at(2499)).rows).toHaveLength(2500);
  });

  it('un rango sin ningún cobro hace un pedido y deja la cobertura declarada', async () => {
    const { adapter, calls } = makeAdapter([]);
    const [summary] = await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: at(3) });
    expect(calls).toHaveLength(1);
    expect(summary).toMatchObject({ newRows: 0, totalRows: 0, requests: 1, gaps: 1 });
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: at(0), to: at(3) });
  });

  it('sincroniza varios pares de a uno, cada uno con su resumen', async () => {
    const { adapter, calls } = makeAdapter([...series(4), ...series(3, 'BNBUSDT')]);
    const summaries = await syncFunding(deps(adapter), { symbols: [SYMBOL, 'BNBUSDT'], from: at(0), to: at(3) });
    expect(summaries.map((s) => [s.symbol, s.newRows])).toEqual([[SYMBOL, 4], ['BNBUSDT', 3]]);
    expect(calls.map((c) => c.symbol)).toEqual([SYMBOL, 'BNBUSDT']);
  });
});

describe('syncFunding: idempotencia y ampliación', () => {
  it('repetir el mismo sync da 0 filas nuevas y 0 pedidos de funding', async () => {
    const { adapter, calls } = makeAdapter(series(10));
    const request = { symbols: [SYMBOL], from: at(0), to: at(9) };
    await syncFunding(deps(adapter, { pageSize: 4 }), request);
    const callsAfterFirst = calls.length;
    const [again] = await syncFunding(deps(adapter, { pageSize: 4 }), request);
    expect(calls.length).toBe(callsAfterFirst);
    expect(again).toMatchObject({ newRows: 0, requests: 0, totalRows: 10 });
    expect(cache.prepare('SELECT COUNT(*) FROM funding_rates').pluck().get()).toBe(10);
  });

  it('ampliar `from` hacia atrás pide solo lo que falta, pegado a la cobertura', async () => {
    const { adapter, calls } = makeAdapter(series(10));
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(5), to: at(9) });
    calls.length = 0;
    const [summary] = await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: at(9) });
    expect(calls).toEqual([{ symbol: SYMBOL, startTime: at(0), endTime: at(5) - 1, limit: 1000 }]);
    expect(summary).toMatchObject({ newRows: 5, totalRows: 10, requests: 1 });
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: at(0), to: at(9) });
  });

  it('ampliar `to` hacia adelante pide solo lo que falta, a partir de la cobertura', async () => {
    const { adapter, calls } = makeAdapter(series(10));
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: at(4) });
    calls.length = 0;
    const [summary] = await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: at(9) });
    expect(calls).toEqual([{ symbol: SYMBOL, startTime: at(4) + 1, endTime: at(9), limit: 1000 }]);
    expect(summary).toMatchObject({ newRows: 5, totalRows: 10, requests: 1 });
  });

  it('ampliar hacia los dos lados hace dos rangos, un pedido cada uno', async () => {
    const { adapter, calls } = makeAdapter(series(10));
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(3), to: at(6) });
    calls.length = 0;
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: at(9) });
    expect(calls.map((c) => [c.startTime, c.endTime])).toEqual([
      [at(0), at(3) - 1],
      [at(6) + 1, at(9)],
    ]);
    expect(loadFunding(cache, SYMBOL, at(0), at(9)).rows).toHaveLength(10);
  });

  it('un rango más chico que la cobertura no pide nada', async () => {
    const { adapter, calls } = makeAdapter(series(10));
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: at(9) });
    calls.length = 0;
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(2), to: at(4) });
    expect(calls).toEqual([]);
  });
});

describe('syncFunding: el presente', () => {
  it('con `to` = ahora la cobertura queda en ahora - 1 h y la segunda corrida vuelve a pedir solo ese tramo', async () => {
    const { adapter, calls } = makeAdapter(series(10));
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: NOW });
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: at(0), to: NOW - H });
    calls.length = 0;
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: NOW });
    expect(calls).toEqual([{ symbol: SYMBOL, startTime: NOW - H + 1, endTime: NOW, limit: 1000 }]);
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: at(0), to: NOW - H });
  });

  it('si llega una fila más allá de ahora - 1 h, la cobertura llega hasta esa fila', async () => {
    const late = NOW - 30 * 60 * 1000;
    const { adapter } = makeAdapter([...series(3), { symbol: SYMBOL, fundingTime: late, fundingRate: 0.0001, markPrice: 100 }]);
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: NOW });
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: at(0), to: late });
  });

  it('un rango del pasado se confirma entero y repetirlo no pide nada', async () => {
    const to = NOW - 3 * 24 * H;
    const { adapter, calls } = makeAdapter(series(10));
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to });
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: at(0), to });
    calls.length = 0;
    const [again] = await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to });
    expect(calls).toEqual([]);
    expect(again).toMatchObject({ requests: 0, newRows: 0 });
  });
});

describe('syncFunding: cortes a mitad', () => {
  it('si falla la 2.ª página, propaga el error, conserva lo bajado y la cobertura es [from, último cobro]', async () => {
    const { adapter, calls } = makeAdapter(series(10), { failOnCall: 2 });
    await expect(syncFunding(deps(adapter, { pageSize: 4 }), { symbols: [SYMBOL], from: at(0), to: at(9) })).rejects.toThrow('corte de prueba');
    expect(calls).toHaveLength(2);
    expect(cache.prepare('SELECT COUNT(*) FROM funding_rates').pluck().get()).toBe(4);
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: at(0), to: at(3) });
  });

  it('después del corte, la corrida siguiente sigue desde donde quedó sin repetir lo bajado', async () => {
    const data = series(10);
    const failing = makeAdapter(data, { failOnCall: 2 });
    await expect(syncFunding(deps(failing.adapter, { pageSize: 4 }), { symbols: [SYMBOL], from: at(0), to: at(9) })).rejects.toThrow();
    const healthy = makeAdapter(data);
    const [summary] = await syncFunding(deps(healthy.adapter, { pageSize: 4 }), { symbols: [SYMBOL], from: at(0), to: at(9) });
    expect(healthy.calls[0]?.startTime).toBe(at(3) + 1);
    expect(summary).toMatchObject({ newRows: 6, totalRows: 10 });
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: at(0), to: at(9) });
  });

  it('un corte hacia atrás con cobertura previa guarda las filas y la cobertura no cambia', async () => {
    const data = series(12);
    const first = makeAdapter(data);
    await syncFunding(deps(first.adapter), { symbols: [SYMBOL], from: at(8), to: at(11) });
    const failing = makeAdapter(data, { failOnCall: 2 });
    await expect(syncFunding(deps(failing.adapter, { pageSize: 2 }), { symbols: [SYMBOL], from: at(0), to: at(11) })).rejects.toThrow();
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: at(8), to: at(11) });
    expect(cache.prepare('SELECT COUNT(*) FROM funding_rates').pluck().get()).toBe(4 + 2); // 4 previas + la 1.ª página hacia atrás
    // la próxima corrida completa sin duplicar y deja la cobertura entera
    const healthy = makeAdapter(data);
    const [summary] = await syncFunding(deps(healthy.adapter, { pageSize: 2 }), { symbols: [SYMBOL], from: at(0), to: at(11) });
    expect(summary).toMatchObject({ totalRows: 12, newRows: 6 });
    expect(fundingCoverage(cache, SYMBOL)).toEqual({ from: at(0), to: at(11) });
  });

  it('si falla un par, los pares anteriores quedan guardados', async () => {
    const data = [...series(4), ...series(4, 'BNBUSDT')];
    const { adapter } = makeAdapter(data, { failOnCall: 2 });
    await expect(syncFunding(deps(adapter), { symbols: [SYMBOL, 'BNBUSDT'], from: at(0), to: at(3) })).rejects.toThrow('corte de prueba');
    expect(loadFunding(cache, SYMBOL, at(0), at(3)).rows).toHaveLength(4);
    expect(fundingCoverage(cache, 'BNBUSDT')).toBeNull();
  });
});

describe('syncFunding: huecos en el resumen', () => {
  it('cuenta los huecos de más de maxGapMs dentro de la cobertura', async () => {
    const data = series(10).filter((r) => r.fundingTime !== at(4) && r.fundingTime !== at(5)); // salto de 24 h
    const { adapter } = makeAdapter(data);
    const [summary] = await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: at(9) });
    expect(summary).toMatchObject({ totalRows: 8, gaps: 1 });
  });

  it('un salto de exactamente maxGapMs no cuenta como hueco', async () => {
    const { adapter } = makeAdapter(series(10));
    const [summary] = await syncFunding(deps(adapter, { maxGapMs: EIGHT_H }), { symbols: [SYMBOL], from: at(0), to: at(9) });
    expect(summary?.gaps).toBe(0);
    const [strict] = await syncFunding(deps(adapter, { maxGapMs: EIGHT_H - 1 }), { symbols: [SYMBOL], from: at(0), to: at(9) });
    expect(strict?.gaps).toBe(9);
  });

  it('registra un resumen por par en el log', async () => {
    const { adapter } = makeAdapter(series(3));
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: at(2) });
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ symbol: SYMBOL, newRows: 3 }), 'funding_sync_series');
  });
});

describe('syncFunding: filtros del par', () => {
  it('guarda los filtros con el momento de now()', async () => {
    const { adapter } = makeAdapter(series(2));
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: at(1) });
    const { filters, fetchedAt } = loadSymbolFilters(cache, SYMBOL);
    expect(fetchedAt).toBe(NOW);
    expect(filters.symbol).toBe(SYMBOL);
    expect(filters.tickSize).toBeGreaterThan(0);
    expect(filters.stepSize).toBeGreaterThan(0);
  });

  it('repetir el sync actualiza el momento de los filtros sin duplicarlos', async () => {
    const { adapter } = makeAdapter(series(2));
    await syncFunding(deps(adapter), { symbols: [SYMBOL], from: at(0), to: at(1) });
    await syncFunding(deps(adapter, { now: () => NOW + 1000 }), { symbols: [SYMBOL], from: at(0), to: at(1) });
    expect(loadSymbolFilters(cache, SYMBOL).fetchedAt).toBe(NOW + 1000);
    expect(cache.prepare('SELECT COUNT(*) FROM symbol_filters').pluck().get()).toBe(1);
  });

  it('un par que falta en exchangeInfo no rompe el sync: avisa y sigue con los demás', async () => {
    const { adapter } = makeAdapter(series(3));
    const withHole: FundingSyncDeps['adapter'] = {
      getFundingRateHistory: adapter.getFundingRateHistory,
      getExchangeInfo: async (symbols) => {
        const all = await adapter.getExchangeInfo([SYMBOL]);
        return new Map([...all].filter(([symbol]) => symbols.includes(symbol)));
      },
    };
    const summaries = await syncFunding(deps(withHole), { symbols: [SYMBOL, 'XXXUSDT'], from: at(0), to: at(2) });
    expect(summaries.map((s) => s.symbol)).toEqual([SYMBOL, 'XXXUSDT']);
    expect(loadSymbolFilters(cache, SYMBOL).filters.symbol).toBe(SYMBOL);
    expect(() => loadSymbolFilters(cache, 'XXXUSDT')).toThrow(MissingFiltersError);
    expect(logger.warn).toHaveBeenCalledWith({ symbol: 'XXXUSDT' }, 'symbol_filters_missing');
  });

  it('si exchangeInfo falla, el funding ya bajado se conserva y el error se propaga', async () => {
    const { adapter } = makeAdapter(series(3));
    const broken: FundingSyncDeps['adapter'] = { ...adapter, getExchangeInfo: () => Promise.reject(new Error('exchangeInfo caído')) };
    await expect(syncFunding(deps(broken), { symbols: [SYMBOL], from: at(0), to: at(2) })).rejects.toThrow('exchangeInfo caído');
    expect(loadFunding(cache, SYMBOL, at(0), at(2)).rows).toHaveLength(3);
  });
});
