// Pruebas de la temporalidad de 5 minutos (TB-41) en la caché y el sync: grilla de 5 min, huecos, MissingCandlesError con el
// comando sugerido, paginación y retomar tras un corte sin duplicar. Adaptador falso y caché en memoria; sin red.
import { describe, expect, it, vi } from 'vitest';
import { INTERVAL_MS, type SeriesKey } from '../exchange/types.js';
import { createFakeExchange, makeCandles } from '../../tests/helpers/fake-exchange.js';
import { alignRange, loadCandles, MissingCandlesError, missingRanges, openCandleCache, saveBatch, seriesStats } from './candle-cache.js';
import { syncCandles, type SyncDeps } from './candle-sync.js';

const key: SeriesKey = { symbol: 'BTCUSDT', interval: '5m' };
const M5 = 300_000;
const T0 = Date.UTC(2025, 11, 1);

function setup(pageSize = 1000) {
  const exchange = createFakeExchange();
  const cache = openCandleCache(':memory:');
  const logger = { info: vi.fn(), warn: vi.fn() };
  const deps: SyncDeps = { adapter: exchange, cache, logger, pageSize };
  return { exchange, cache, deps };
}

const req = (count: number) => ({ symbols: ['BTCUSDT'], intervals: ['5m' as const], from: T0, to: T0 + count * M5 - 1 });

describe('5m: duración', () => {
  it('INTERVAL_MS de 5m son 300000 ms', () => {
    expect(INTERVAL_MS['5m']).toBe(300000);
  });
});

describe('5m: alignRange', () => {
  it('alinea a la grilla de 5 minutos y deja solo velas enteras', () => {
    // 00:02 a 00:19:59.999 -> primera vela 00:05, última que abre a las 00:10 (la de 00:15 cierra a las 00:19:59.999)
    expect(alignRange('5m', T0 + 2 * 60_000, T0 + 20 * 60_000 - 1)).toEqual({ from: T0 + 5 * 60_000, to: T0 + 15 * 60_000 });
  });

  it('un rango exacto de una vela da esa vela; uno más corto da null', () => {
    expect(alignRange('5m', T0, T0 + M5 - 1)).toEqual({ from: T0, to: T0 });
    expect(alignRange('5m', T0, T0 + M5 - 2)).toBeNull();
  });
});

describe('5m: missingRanges y loadCandles', () => {
  it('una caché vacía falta todo el rango, y una vela de 5m en medio lo parte en dos', () => {
    const cache = openCandleCache(':memory:');
    expect(missingRanges(cache, key, T0, T0 + 5 * M5 - 1)).toEqual([{ from: T0, to: T0 + 4 * M5 }]);
    saveBatch(cache, { candles: makeCandles(key, T0 + 2 * M5, 1), gaps: [] });
    expect(missingRanges(cache, key, T0, T0 + 5 * M5 - 1)).toEqual([
      { from: T0, to: T0 + M5 },
      { from: T0 + 3 * M5, to: T0 + 4 * M5 },
    ]);
  });

  it('un hueco registrado cubre su rango y no se considera faltante', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, {
      candles: [...makeCandles(key, T0, 2), ...makeCandles(key, T0 + 4 * M5, 1)],
      gaps: [{ ...key, from: T0 + 2 * M5, to: T0 + 3 * M5, kind: 'gap' }],
    });
    expect(missingRanges(cache, key, T0, T0 + 5 * M5 - 1)).toEqual([]);
    const loaded = loadCandles(cache, 'BTCUSDT', '5m', T0, T0 + 5 * M5 - 1);
    expect(loaded.candles.map((c) => c.openTime)).toEqual([T0, T0 + M5, T0 + 4 * M5]);
    expect(loaded.gaps).toEqual([{ from: T0 + 2 * M5, to: T0 + 3 * M5, kind: 'gap' }]);
  });

  it('loadCandles con faltantes lanza MissingCandlesError con el comando sugerido con --interval 5m', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, { candles: makeCandles(key, T0, 2), gaps: [] });
    let error: unknown;
    try {
      loadCandles(cache, 'BTCUSDT', '5m', T0, T0 + 4 * M5 - 1);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(MissingCandlesError);
    const message = (error as MissingCandlesError).message;
    expect(message).toContain('pnpm candles:sync --symbol BTCUSDT --interval 5m --from 2025-12-01');
    expect(message).toContain('2025-12-01T00:10:00.000Z a 2025-12-01T00:15:00.000Z');
    expect((error as MissingCandlesError).missing).toEqual([{ from: T0 + 2 * M5, to: T0 + 3 * M5 }]);
  });

  it('loadCandles de un rango menor a una vela de 5m devuelve vacío sin error', () => {
    const cache = openCandleCache(':memory:');
    expect(loadCandles(cache, 'BTCUSDT', '5m', T0, T0 + M5 - 2)).toEqual({ candles: [], gaps: [] });
  });
});

describe('5m: syncCandles', () => {
  it('pagina con páginas de 1000 velas de 5m y guarda todas sin repetir', async () => {
    const { exchange, cache, deps } = setup(1000);
    exchange.setRest(key, makeCandles(key, T0, 2500));
    const [summary] = await syncCandles(deps, req(2500));
    expect(summary).toMatchObject({ interval: '5m', newCandles: 2500, totalCandles: 2500, gaps: 0, requests: 3 });
    expect(summary?.to).toBe(new Date(T0 + 2499 * M5).toISOString());
    expect(exchange.klinesCalls.map((c) => [c.interval, c.startTime, c.limit])).toEqual([
      ['5m', T0, 1000],
      ['5m', T0 + 1000 * M5, 1000],
      ['5m', T0 + 2000 * M5, 1000],
    ]);
    expect(loadCandles(cache, 'BTCUSDT', '5m', T0, T0 + 2500 * M5 - 1).candles).toHaveLength(2500);
  });

  it('retoma después de un corte: conserva lo guardado, no duplica y pide desde la vela que falta', async () => {
    const { exchange, cache, deps } = setup(10);
    exchange.setRest(key, makeCandles(key, T0, 35));
    // la segunda página falla: la primera (10 velas) ya quedó guardada
    const original = exchange.getKlines.bind(exchange);
    let calls = 0;
    exchange.getKlines = (symbol, interval, options) => {
      calls += 1;
      return calls === 2 ? Promise.reject(new Error('corte de red')) : original(symbol, interval, options);
    };
    await expect(syncCandles(deps, req(35))).rejects.toThrow('corte de red');
    expect(seriesStats(cache, key).totalCandles).toBe(10);

    exchange.getKlines = original;
    exchange.klinesCalls.length = 0;
    const [summary] = await syncCandles(deps, req(35));
    expect(summary).toMatchObject({ newCandles: 25, totalCandles: 35, gaps: 0, requests: 3 });
    expect(exchange.klinesCalls[0]?.startTime).toBe(T0 + 10 * M5);
    const loaded = loadCandles(cache, 'BTCUSDT', '5m', T0, T0 + 35 * M5 - 1);
    expect(loaded.candles.map((c) => c.openTime)).toEqual(Array.from({ length: 35 }, (_, i) => T0 + i * M5));

    // tercera corrida: no pide nada
    exchange.klinesCalls.length = 0;
    const [again] = await syncCandles(deps, req(35));
    expect(again).toMatchObject({ newCandles: 0, requests: 0 });
    expect(exchange.klinesCalls).toHaveLength(0);
  });

  it('registra un hueco real de Binance en la grilla de 5m', async () => {
    const { exchange, cache, deps } = setup();
    exchange.setRest(key, [...makeCandles(key, T0, 3), ...makeCandles(key, T0 + 6 * M5, 2)]);
    const [summary] = await syncCandles(deps, req(8));
    expect(summary).toMatchObject({ newCandles: 5, gaps: 1, newGaps: 1 });
    expect(loadCandles(cache, 'BTCUSDT', '5m', T0, T0 + 8 * M5 - 1).gaps).toEqual([{ from: T0 + 3 * M5, to: T0 + 5 * M5, kind: 'gap' }]);
  });

  it('un rango menor a 5 minutos se saltea sin pedir nada', async () => {
    const { exchange, deps } = setup();
    const [summary] = await syncCandles(deps, { symbols: ['BTCUSDT'], intervals: ['5m'], from: T0, to: T0 + M5 - 2 });
    expect(summary?.skippedReason).toMatch(/vela cerrada/);
    expect(exchange.klinesCalls).toHaveLength(0);
  });
});
