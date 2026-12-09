// Tests del almacén de velas: duplicados, huecos, orden, tope por serie y series independientes.
import { describe, expect, it } from 'vitest';
import { INTERVAL_MS, type SeriesKey } from '../exchange/types.js';
import { makeCandle, makeCandles } from '../../tests/helpers/fake-exchange.js';
import { createCandleStore } from './candle-store.js';

const key: SeriesKey = { symbol: 'SOLUSDT', interval: '1h' };
const H = INTERVAL_MS['1h'];
const T0 = Date.UTC(2025, 11, 1);

function openTimes(candles: readonly { openTime: number }[]): number[] {
  return candles.map((c) => c.openTime);
}

describe('createCandleStore', () => {
  it('guarda una serie contigua y devuelve las velas agregadas', () => {
    const store = createCandleStore(10);
    const result = store.merge(key, makeCandles(key, T0, 3));
    expect(result.gapAt).toBeNull();
    expect(openTimes(result.added)).toEqual([T0, T0 + H, T0 + 2 * H]);
    expect(store.last(key)?.openTime).toBe(T0 + 2 * H);
  });

  it('ignora una vela repetida (mismo openTime) y una más vieja que la última', () => {
    const store = createCandleStore(10);
    store.merge(key, makeCandles(key, T0, 3));
    const result = store.merge(key, [makeCandle(key, T0 + 2 * H), makeCandle(key, T0)]);
    expect(result).toEqual({ added: [], gapAt: null });
    expect(store.series(key)).toHaveLength(3);
  });

  it('fusionar dos veces lo mismo es idempotente', () => {
    const store = createCandleStore(10);
    const candles = makeCandles(key, T0, 4);
    store.merge(key, candles);
    const again = store.merge(key, candles);
    expect(again.added).toEqual([]);
    expect(openTimes(store.series(key))).toEqual(openTimes(candles));
  });

  it('una vela que deja un hueco no se agrega y devuelve el openTime que falta', () => {
    const store = createCandleStore(10);
    store.merge(key, makeCandles(key, T0, 2));
    const result = store.merge(key, [makeCandle(key, T0 + 3 * H)]);
    expect(result.added).toEqual([]);
    expect(result.gapAt).toBe(T0 + 2 * H);
    expect(store.series(key)).toHaveLength(2);
  });

  it('con un hueco en medio del lote agrega lo anterior y corta ahí', () => {
    const store = createCandleStore(10);
    store.merge(key, makeCandles(key, T0, 1));
    const result = store.merge(key, [makeCandle(key, T0 + H), makeCandle(key, T0 + 3 * H), makeCandle(key, T0 + 4 * H)]);
    expect(openTimes(result.added)).toEqual([T0 + H]);
    expect(result.gapAt).toBe(T0 + 2 * H);
    expect(store.last(key)?.openTime).toBe(T0 + H);
  });

  it('descarta las más viejas al pasar el tope, también cuando hay un hueco', () => {
    const store = createCandleStore(3);
    store.merge(key, makeCandles(key, T0, 5));
    expect(openTimes(store.series(key))).toEqual([T0 + 2 * H, T0 + 3 * H, T0 + 4 * H]);
    store.merge(key, [makeCandle(key, T0 + 5 * H), makeCandle(key, T0 + 9 * H)]);
    expect(openTimes(store.series(key))).toEqual([T0 + 3 * H, T0 + 4 * H, T0 + 5 * H]);
  });

  it('las series son independientes por par y por temporalidad', () => {
    const store = createCandleStore(10);
    const other: SeriesKey = { symbol: 'XRPUSDT', interval: '1h' };
    const fourHours: SeriesKey = { symbol: 'SOLUSDT', interval: '4h' };
    store.merge(key, makeCandles(key, T0, 2));
    expect(store.last(other)).toBeUndefined();
    expect(store.series(fourHours)).toEqual([]);
  });

  it('series() devuelve una copia y clear() vacía la serie', () => {
    const store = createCandleStore(10);
    store.merge(key, makeCandles(key, T0, 2));
    store.series(key).pop();
    expect(store.series(key)).toHaveLength(2);
    store.clear(key);
    expect(store.last(key)).toBeUndefined();
    expect(store.merge(key, makeCandles(key, T0 + 10 * H, 1)).gapAt).toBeNull();
  });
});
