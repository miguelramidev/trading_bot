// Tests de syncCandles: descarga paginada, segunda corrida sin pedidos, extender el rango, huecos reales e inicio del par,
// regla 4 (solo velas cerradas y dentro del rango), cortes por error del adaptador. Adaptador falso y caché en memoria.
import { describe, expect, it, vi } from 'vitest';
import { INTERVAL_MS, type SeriesKey } from '../exchange/types.js';
import { createFakeExchange, makeCandle, makeCandles } from '../../tests/helpers/fake-exchange.js';
import { loadCandles, MissingCandlesError, openCandleCache, seriesStats } from './candle-cache.js';
import { syncCandles, type SyncDeps } from './candle-sync.js';

const key: SeriesKey = { symbol: 'SOLUSDT', interval: '1h' };
const H = INTERVAL_MS['1h'];
const T0 = Date.UTC(2025, 11, 1);

function setup(pageSize = 1000) {
  const exchange = createFakeExchange();
  const cache = openCandleCache(':memory:');
  const logger = { info: vi.fn(), warn: vi.fn() };
  const deps: SyncDeps = { adapter: exchange, cache, logger, pageSize };
  return { exchange, cache, logger, deps };
}

/** Pedido de `count` velas de 1h desde T0. */
function req(count: number, from = T0) {
  return { symbols: ['SOLUSDT'], intervals: ['1h' as const], from, to: T0 + count * H - 1 };
}

function openTimes(candles: readonly { openTime: number }[]): number[] {
  return candles.map((c) => c.openTime);
}

describe('syncCandles: primera descarga', () => {
  it('pagina más de 1000 velas con el tamaño de página por defecto y las guarda todas', async () => {
    const { exchange, cache, deps } = setup(1000);
    exchange.setRest(key, makeCandles(key, T0, 2500));
    const [summary] = await syncCandles(deps, req(2500));
    expect(summary).toEqual({
      symbol: 'SOLUSDT',
      interval: '1h',
      newCandles: 2500,
      totalCandles: 2500,
      from: '2025-12-01T00:00:00.000Z',
      to: new Date(T0 + 2499 * H).toISOString(),
      gaps: 0,
      newGaps: 0,
      requests: 3,
    });
    expect(exchange.klinesCalls.map((c) => c.startTime)).toEqual([T0, T0 + 1000 * H, T0 + 2000 * H]);
    expect(exchange.klinesCalls.every((c) => c.limit === 1000 && c.symbol === 'SOLUSDT' && c.interval === '1h')).toBe(true);
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 2500 * H - 1).candles).toHaveLength(2500);
  });

  it('pagina con una página chica y no pierde ni repite velas', async () => {
    const { exchange, cache, deps } = setup(3);
    const rest = makeCandles(key, T0, 7);
    exchange.setRest(key, rest);
    const [summary] = await syncCandles(deps, req(7));
    expect(summary?.requests).toBe(3);
    expect(summary?.newCandles).toBe(7);
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 7 * H - 1).candles).toEqual(rest);
  });

  it('con un rango que es múltiplo exacto de la página no pide una página de más', async () => {
    const { exchange, deps } = setup(3);
    exchange.setRest(key, makeCandles(key, T0, 9));
    const [summary] = await syncCandles(deps, req(9));
    expect(summary?.requests).toBe(3);
    expect(summary?.totalCandles).toBe(9);
  });

  it('registra el resumen de cada serie en el log', async () => {
    const { exchange, logger, deps } = setup();
    exchange.setRest(key, makeCandles(key, T0, 3));
    await syncCandles(deps, req(3));
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info.mock.calls[0]?.[1]).toBe('candles_sync_series');
    expect(logger.info.mock.calls[0]?.[0]).toMatchObject({ symbol: 'SOLUSDT', newCandles: 3 });
  });

  it('sincroniza cada par con cada temporalidad por separado', async () => {
    const { exchange, deps } = setup();
    const btc: SeriesKey = { symbol: 'BTCUSDT', interval: '1h' };
    const sol4h: SeriesKey = { symbol: 'SOLUSDT', interval: '4h' };
    exchange.setRest(key, makeCandles(key, T0, 8));
    exchange.setRest(btc, makeCandles(btc, T0, 8));
    exchange.setRest(sol4h, makeCandles(sol4h, T0, 2));
    const summaries = await syncCandles(deps, {
      symbols: ['SOLUSDT', 'BTCUSDT'],
      intervals: ['1h', '4h'],
      from: T0,
      to: T0 + 8 * H - 1,
    });
    expect(summaries.map((s) => `${s.symbol} ${s.interval} ${s.totalCandles}`)).toEqual([
      'SOLUSDT 1h 8',
      'SOLUSDT 4h 2',
      'BTCUSDT 1h 8',
      'BTCUSDT 4h 0',
    ]);
  });

  it('un rango menor a una vela no pide nada y devuelve la serie salteada con su motivo', async () => {
    const { exchange, logger, deps } = setup();
    exchange.setRest(key, makeCandles(key, T0, 3));
    const summaries = await syncCandles(deps, { symbols: ['SOLUSDT'], intervals: ['1h'], from: T0, to: T0 + H - 2 });
    expect(summaries).toEqual([
      {
        symbol: 'SOLUSDT',
        interval: '1h',
        newCandles: 0,
        totalCandles: 0,
        from: null,
        to: null,
        gaps: 0,
        newGaps: 0,
        requests: 0,
        skippedReason: 'el rango pedido no alcanza una vela cerrada entera',
      },
    ]);
    expect(exchange.klinesCalls).toHaveLength(0);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info.mock.calls[0]?.[1]).toBe('candles_sync_series_skipped');
    expect(logger.info.mock.calls[0]?.[0]).toMatchObject({ symbol: 'SOLUSDT', interval: '1h' });
  });

  it('salta solo la serie que no alcanza una vela y sigue con las demás', async () => {
    const { exchange, deps } = setup();
    exchange.setRest(key, makeCandles(key, T0, 4));
    // Entre T0+1h y T0+4h-1 entran 3 velas de 1h, pero ninguna de 4h (la de T0 ya empezó y la de T0+4h cierra después).
    const summaries = await syncCandles(deps, { symbols: ['SOLUSDT'], intervals: ['1h', '4h'], from: T0 + H, to: T0 + 4 * H - 1 });
    expect(summaries[0]).toMatchObject({ interval: '1h', totalCandles: 3 });
    expect(summaries[0]?.skippedReason).toBeUndefined();
    expect(summaries[1]).toMatchObject({ interval: '4h', requests: 0, from: null });
    expect(summaries[1]?.skippedReason).toBe('el rango pedido no alcanza una vela cerrada entera');
  });
});

describe('syncCandles: repetir y extender', () => {
  it('la segunda corrida igual no hace pedidos, no suma velas y no duplica', async () => {
    const { exchange, cache, deps } = setup(1000);
    exchange.setRest(key, makeCandles(key, T0, 1200));
    await syncCandles(deps, req(1200));
    const callsBefore = exchange.klinesCalls.length;
    const [again] = await syncCandles(deps, req(1200));
    expect(exchange.klinesCalls).toHaveLength(callsBefore);
    expect(again).toMatchObject({ requests: 0, newCandles: 0, totalCandles: 1200, newGaps: 0 });
    expect(seriesStats(cache, key).totalCandles).toBe(1200);
  });

  it('extender --to hace un solo pedido que empieza justo después de la última vela guardada', async () => {
    const { exchange, cache, deps } = setup();
    exchange.setRest(key, makeCandles(key, T0, 10));
    await syncCandles(deps, req(5));
    exchange.klinesCalls.length = 0;
    const [summary] = await syncCandles(deps, req(10));
    expect(exchange.klinesCalls).toHaveLength(1);
    expect(exchange.klinesCalls[0]?.startTime).toBe(T0 + 5 * H);
    expect(summary).toMatchObject({ newCandles: 5, totalCandles: 10, requests: 1 });
    expect(openTimes(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 10 * H - 1).candles)).toEqual(
      Array.from({ length: 10 }, (_, i) => T0 + i * H),
    );
  });

  it('extender --from hacia atrás pide solo el tramo anterior', async () => {
    const { exchange, deps } = setup();
    exchange.setRest(key, makeCandles(key, T0 - 4 * H, 14));
    await syncCandles(deps, req(10));
    exchange.klinesCalls.length = 0;
    const [summary] = await syncCandles(deps, { symbols: ['SOLUSDT'], intervals: ['1h'], from: T0 - 4 * H, to: T0 + 10 * H - 1 });
    expect(exchange.klinesCalls).toHaveLength(1);
    expect(exchange.klinesCalls[0]?.startTime).toBe(T0 - 4 * H);
    expect(summary).toMatchObject({ newCandles: 4, totalCandles: 14, from: new Date(T0 - 4 * H).toISOString() });
  });

  it('un tramo anterior que Binance no tiene queda como inicio del par y no se pide de nuevo', async () => {
    const { exchange, deps } = setup();
    exchange.setRest(key, makeCandles(key, T0, 10));
    await syncCandles(deps, req(10));
    const wider = { symbols: ['SOLUSDT'], intervals: ['1h' as const], from: T0 - 6 * H, to: T0 + 10 * H - 1 };
    exchange.klinesCalls.length = 0;
    const [first] = await syncCandles(deps, wider);
    expect(first?.newCandles).toBe(0);
    expect(first?.gaps).toBe(0);
    expect(exchange.klinesCalls).toHaveLength(1);
    exchange.klinesCalls.length = 0;
    const [second] = await syncCandles(deps, wider);
    expect(exchange.klinesCalls).toHaveLength(0);
    expect(second?.requests).toBe(0);
  });
});

describe('syncCandles: huecos de Binance', () => {
  it('un salto en medio se registra como gap, cuenta en gapCount y no se vuelve a pedir', async () => {
    const { exchange, cache, deps } = setup();
    exchange.setRest(key, [...makeCandles(key, T0, 5), ...makeCandles(key, T0 + 7 * H, 3)]);
    const [summary] = await syncCandles(deps, req(10));
    expect(summary).toMatchObject({ newCandles: 8, totalCandles: 8, gaps: 1, newGaps: 1, requests: 1 });
    const loaded = loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 10 * H - 1);
    expect(loaded.gaps).toEqual([{ from: T0 + 5 * H, to: T0 + 6 * H, kind: 'gap' }]);
    expect(openTimes(loaded.candles)).toEqual([T0, T0 + H, T0 + 2 * H, T0 + 3 * H, T0 + 4 * H, T0 + 7 * H, T0 + 8 * H, T0 + 9 * H]);

    exchange.klinesCalls.length = 0;
    const [again] = await syncCandles(deps, req(10));
    expect(exchange.klinesCalls).toHaveLength(0);
    expect(again).toMatchObject({ requests: 0, newGaps: 0, gaps: 1 });
  });

  it('un salto justo en el límite entre dos páginas también es un gap', async () => {
    const { exchange, cache, deps } = setup(3);
    exchange.setRest(key, [...makeCandles(key, T0, 3), ...makeCandles(key, T0 + 4 * H, 3)]);
    const [summary] = await syncCandles(deps, req(7));
    expect(summary).toMatchObject({ totalCandles: 6, gaps: 1, newGaps: 1 });
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 7 * H - 1).gaps).toEqual([{ from: T0 + 3 * H, to: T0 + 3 * H, kind: 'gap' }]);
  });

  it('un salto dentro de una página que no es la primera se registra una sola vez', async () => {
    const { exchange, cache, deps } = setup(3);
    exchange.setRest(key, [...makeCandles(key, T0, 4), ...makeCandles(key, T0 + 6 * H, 3)]);
    const [summary] = await syncCandles(deps, req(9));
    expect(summary).toMatchObject({ totalCandles: 7, gaps: 1, newGaps: 1 });
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 9 * H - 1).gaps).toEqual([{ from: T0 + 4 * H, to: T0 + 5 * H, kind: 'gap' }]);
  });

  it('si el par empieza después de from, el tramo inicial es listing, no suma a gapCount y no se vuelve a pedir', async () => {
    const { exchange, cache, deps } = setup();
    exchange.setRest(key, makeCandles(key, T0 + 3 * H, 7));
    const [summary] = await syncCandles(deps, req(10));
    expect(summary).toMatchObject({ newCandles: 7, totalCandles: 7, gaps: 0, newGaps: 0 });
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 10 * H - 1).gaps).toEqual([{ from: T0, to: T0 + 2 * H, kind: 'listing' }]);

    exchange.klinesCalls.length = 0;
    const [again] = await syncCandles(deps, req(10));
    expect(exchange.klinesCalls).toHaveLength(0);
    expect(again?.requests).toBe(0);
  });

  it('si todas las velas son posteriores al rango y no hay nada antes, el rango entero es listing', async () => {
    const { exchange, cache, deps } = setup();
    exchange.setRest(key, makeCandles(key, T0 + 20 * H, 5));
    const [summary] = await syncCandles(deps, req(10));
    expect(summary).toMatchObject({ newCandles: 0, totalCandles: 0, gaps: 0, from: null, to: null });
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 10 * H - 1)).toEqual({
      candles: [],
      gaps: [{ from: T0, to: T0 + 9 * H, kind: 'listing' }],
    });
  });

  it('si todas las velas son posteriores al rango pero ya había velas antes, el rango faltante es un gap', async () => {
    const { exchange, cache, deps } = setup();
    exchange.setRest(key, makeCandles(key, T0, 3));
    await syncCandles(deps, req(3));
    exchange.setRest(key, makeCandles(key, T0 + 20 * H, 5));
    const [summary] = await syncCandles(deps, req(8));
    expect(summary).toMatchObject({ totalCandles: 3, gaps: 1, newGaps: 1 });
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 8 * H - 1).gaps).toEqual([{ from: T0 + 3 * H, to: T0 + 7 * H, kind: 'gap' }]);
  });

  it('extender --from hacia atrás sobre un hueco real deja un único gap y no un listing en medio (dos corridas)', async () => {
    const { exchange, cache, deps } = setup();
    // Velas de T0 a T0+9h, hueco real de T0+10h a T0+19h y velas desde T0+20h.
    exchange.setRest(key, [...makeCandles(key, T0, 10), ...makeCandles(key, T0 + 20 * H, 6)]);
    const range = (from: number) => ({ symbols: ['SOLUSDT'], intervals: ['1h' as const], from, to: T0 + 26 * H - 1 });

    const [first] = await syncCandles(deps, range(T0 + 12 * H));
    // Sin velas antes de T0+12h en la caché, el tramo T0+12h..T0+19h parece el inicio del par.
    expect(first).toMatchObject({ gaps: 0, newGaps: 0 });

    const [second] = await syncCandles(deps, range(T0));
    expect(second).toMatchObject({ totalCandles: 16, gaps: 1 });
    expect(seriesStats(cache, key).gapCount).toBe(1);
    const loaded = loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 26 * H - 1);
    expect(loaded.gaps).toEqual([{ from: T0 + 10 * H, to: T0 + 19 * H, kind: 'gap' }]);
    expect(loaded.candles).toHaveLength(16);

    exchange.klinesCalls.length = 0;
    const [third] = await syncCandles(deps, range(T0));
    expect(exchange.klinesCalls).toHaveLength(0);
    expect(third).toMatchObject({ requests: 0, newGaps: 0, gaps: 1 });
  });

  it('newGaps es neto: reclasificar un listing a gap y unirlo con otro no suma de más', async () => {
    const { exchange, deps } = setup();
    exchange.setRest(key, [...makeCandles(key, T0, 10), ...makeCandles(key, T0 + 20 * H, 6)]);
    const range = (from: number) => ({ symbols: ['SOLUSDT'], intervals: ['1h' as const], from, to: T0 + 26 * H - 1 });
    await syncCandles(deps, range(T0 + 12 * H));
    const [second] = await syncCandles(deps, range(T0));
    // El gap T0+10h..T0+11h se une al reclasificado T0+12h..T0+19h: antes 0 huecos, después 1.
    expect(second?.newGaps).toBe(1);
    expect(second?.gaps).toBe(1);
  });

  it('una respuesta vacía no registra ningún hueco y la próxima corrida vuelve a pedir', async () => {
    const { exchange, cache, deps } = setup();
    const [summary] = await syncCandles(deps, req(5));
    expect(summary).toMatchObject({ newCandles: 0, totalCandles: 0, gaps: 0, newGaps: 0, requests: 1, from: null, to: null });
    expect(() => loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 5 * H - 1)).toThrow(MissingCandlesError);

    exchange.setRest(key, makeCandles(key, T0, 5));
    const [later] = await syncCandles(deps, req(5));
    expect(later).toMatchObject({ newCandles: 5, totalCandles: 5, requests: 1 });
  });

  it('una respuesta vacía a mitad de rango conserva lo guardado y no inventa huecos', async () => {
    const { exchange, cache, deps } = setup(3);
    exchange.setRest(key, makeCandles(key, T0, 3));
    const [summary] = await syncCandles(deps, req(9));
    expect(summary).toMatchObject({ totalCandles: 3, gaps: 0, requests: 2 });
    expect(() => loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 9 * H - 1)).toThrow(MissingCandlesError);
  });
});

describe('syncCandles: solo velas cerradas y dentro del rango (regla 4)', () => {
  it('no guarda la vela en curso ni las posteriores al rango', async () => {
    const { exchange, cache, deps } = setup();
    // Hay 6 velas en el REST; la sexta (T0+5H) es la que está abierta ahora.
    exchange.setRest(key, makeCandles(key, T0, 6));
    const [summary] = await syncCandles(deps, { symbols: ['SOLUSDT'], intervals: ['1h'], from: T0, to: T0 + 5 * H + 30 * 60 * 1000 });
    expect(summary).toMatchObject({ newCandles: 5, totalCandles: 5, to: new Date(T0 + 4 * H).toISOString() });
    expect(() => loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 6 * H - 1)).toThrow(MissingCandlesError);
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 5 * H - 1).candles).toHaveLength(5);
  });

  it('no guarda velas anteriores al rango pedido que el adaptador devuelva de más', async () => {
    const { exchange, deps } = setup();
    exchange.setRest(key, makeCandles(key, T0, 10));
    const adapter = {
      getKlines: async (...args: Parameters<typeof exchange.getKlines>) => {
        const page = await exchange.getKlines(...args);
        return [makeCandle(key, T0 - 3 * H), ...page];
      },
    };
    const [summary] = await syncCandles({ ...deps, adapter }, { symbols: ['SOLUSDT'], intervals: ['1h'], from: T0 + 2 * H, to: T0 + 10 * H - 1 });
    expect(summary).toMatchObject({ totalCandles: 8, from: new Date(T0 + 2 * H).toISOString() });
  });

  it('un to a mitad de vela no pide la vela incompleta como faltante', async () => {
    const { exchange, deps } = setup();
    exchange.setRest(key, makeCandles(key, T0, 6));
    await syncCandles(deps, { symbols: ['SOLUSDT'], intervals: ['1h'], from: T0, to: T0 + 3 * H + 1000 });
    exchange.klinesCalls.length = 0;
    const [again] = await syncCandles(deps, { symbols: ['SOLUSDT'], intervals: ['1h'], from: T0, to: T0 + 3 * H + 1000 });
    expect(again?.requests).toBe(0);
    expect(again?.totalCandles).toBe(3);
  });
});

describe('syncCandles: corte por error del adaptador', () => {
  it('conserva lo guardado y la siguiente corrida sigue desde ahí', async () => {
    const { exchange, cache, deps } = setup(3);
    const rest = makeCandles(key, T0, 9);
    exchange.setRest(key, rest);
    let calls = 0;
    exchange.duringKlines = () => {
      calls += 1;
      if (calls === 2) exchange.failKlines(1);
    };
    await expect(syncCandles(deps, req(9))).rejects.toThrow('fallo de prueba del REST');
    expect(seriesStats(cache, key)).toMatchObject({ totalCandles: 3, firstOpenTime: T0, lastOpenTime: T0 + 2 * H });

    exchange.duringKlines = null;
    exchange.klinesCalls.length = 0;
    const [summary] = await syncCandles(deps, req(9));
    expect(exchange.klinesCalls[0]?.startTime).toBe(T0 + 3 * H);
    expect(summary).toMatchObject({ newCandles: 6, totalCandles: 9 });
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 9 * H - 1).candles).toEqual(rest);
  });

  it('un error en la primera serie no registra la serie fallida y conserva las series ya terminadas', async () => {
    const { exchange, cache, deps, logger } = setup();
    const btc: SeriesKey = { symbol: 'BTCUSDT', interval: '1h' };
    exchange.setRest(key, makeCandles(key, T0, 4));
    exchange.setRest(btc, makeCandles(btc, T0, 4));
    exchange.duringKlines = (call) => {
      if (call.symbol === 'BTCUSDT') exchange.failKlines(1);
    };
    await expect(syncCandles(deps, { symbols: ['SOLUSDT', 'BTCUSDT'], intervals: ['1h'], from: T0, to: T0 + 4 * H - 1 })).rejects.toThrow();
    expect(seriesStats(cache, key).totalCandles).toBe(4);
    expect(seriesStats(cache, btc).totalCandles).toBe(0);
    expect(logger.info).toHaveBeenCalledTimes(1);
  });
});
