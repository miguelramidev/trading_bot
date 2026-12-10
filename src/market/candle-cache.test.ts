// Tests de la caché local de velas (SQLite en memoria o en una carpeta temporal): alignRange, saveBatch, missingRanges,
// hasCandleBefore, seriesStats, loadCandles y openCandleCache.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseCandlesSyncArgs } from '../commands/candles-sync-args.js';
import { INTERVAL_MS, type SeriesKey } from '../exchange/types.js';
import { makeCandle, makeCandles } from '../../tests/helpers/fake-exchange.js';
import {
  alignRange,
  hasCandleBefore,
  loadCandles,
  MissingCandlesError,
  missingRanges,
  openCandleCache,
  saveBatch,
  seriesStats,
} from './candle-cache.js';

const key: SeriesKey = { symbol: 'SOLUSDT', interval: '1h' };
const H = INTERVAL_MS['1h'];
const T0 = Date.UTC(2025, 11, 1);

describe('alignRange', () => {
  it('deja igual un rango ya alineado y cerrado', () => {
    expect(alignRange('1h', T0, T0 + 3 * H - 1)).toEqual({ from: T0, to: T0 + 2 * H });
  });

  it('sube un from no alineado a la próxima vela', () => {
    expect(alignRange('1h', T0 + 1, T0 + 5 * H - 1)).toEqual({ from: T0 + H, to: T0 + 4 * H });
  });

  it('descarta la vela que todavía no cerró cuando to cae a mitad de vela', () => {
    expect(alignRange('1h', T0, T0 + 5 * H + 30 * 60 * 1000)).toEqual({ from: T0, to: T0 + 4 * H });
  });

  it('una vela que cierra un milisegundo después de to no entra', () => {
    expect(alignRange('1h', T0, T0 + 3 * H - 2)).toEqual({ from: T0, to: T0 + H });
  });

  it('devuelve null si el rango es menor a una vela', () => {
    expect(alignRange('1h', T0, T0 + H - 2)).toBeNull();
    expect(alignRange('1h', T0 + 1, T0 + H + 100)).toBeNull();
  });

  it('devuelve null si from es posterior a to', () => {
    expect(alignRange('15m', T0 + 10 * H, T0)).toBeNull();
  });

  it('usa el tamaño de cada temporalidad', () => {
    expect(alignRange('4h', T0, T0 + 8 * 60 * 60 * 1000 - 1)).toEqual({ from: T0, to: T0 + 4 * H });
    expect(alignRange('15m', T0, T0 + 30 * 60 * 1000 - 1)).toEqual({ from: T0, to: T0 + 15 * 60 * 1000 });
  });
});

describe('saveBatch y seriesStats', () => {
  it('guarda velas nuevas y cuenta cuántas eran nuevas', () => {
    const cache = openCandleCache(':memory:');
    expect(saveBatch(cache, { candles: makeCandles(key, T0, 4), gaps: [] })).toBe(4);
    expect(seriesStats(cache, key)).toEqual({ totalCandles: 4, firstOpenTime: T0, lastOpenTime: T0 + 3 * H, gapCount: 0 });
  });

  it('repetir el mismo lote no duplica nada', () => {
    const cache = openCandleCache(':memory:');
    const batch = { candles: makeCandles(key, T0, 4), gaps: [{ ...key, from: T0 + 10 * H, to: T0 + 11 * H, kind: 'gap' as const }] };
    saveBatch(cache, batch);
    expect(saveBatch(cache, batch)).toBe(0);
    expect(seriesStats(cache, key)).toMatchObject({ totalCandles: 4, gapCount: 1 });
  });

  it('una serie sin velas tiene todo en cero o null', () => {
    const cache = openCandleCache(':memory:');
    expect(seriesStats(cache, key)).toEqual({ totalCandles: 0, firstOpenTime: null, lastOpenTime: null, gapCount: 0 });
  });

  it('el inicio del histórico (listing) no cuenta como hueco', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, {
      candles: [],
      gaps: [
        { ...key, from: T0, to: T0 + H, kind: 'listing' },
        { ...key, from: T0 + 5 * H, to: T0 + 5 * H, kind: 'gap' },
      ],
    });
    expect(seriesStats(cache, key).gapCount).toBe(1);
  });

  it('separa las series por par y por temporalidad', () => {
    const cache = openCandleCache(':memory:');
    const other: SeriesKey = { symbol: 'BTCUSDT', interval: '1h' };
    const fourHours: SeriesKey = { symbol: 'SOLUSDT', interval: '4h' };
    saveBatch(cache, { candles: [...makeCandles(key, T0, 3), ...makeCandles(other, T0, 5), ...makeCandles(fourHours, T0, 2)], gaps: [] });
    expect(seriesStats(cache, key).totalCandles).toBe(3);
    expect(seriesStats(cache, other).totalCandles).toBe(5);
    expect(seriesStats(cache, fourHours).totalCandles).toBe(2);
  });

  it('es atómico: si un hueco es inválido no se guarda ninguna vela del lote', () => {
    const cache = openCandleCache(':memory:');
    const bad = { ...key, from: T0, to: T0, kind: 'otro' } as unknown as { symbol: string; interval: '1h'; from: number; to: number; kind: 'gap' };
    expect(() => saveBatch(cache, { candles: makeCandles(key, T0, 3), gaps: [bad] })).toThrow();
    expect(seriesStats(cache, key).totalCandles).toBe(0);
  });
});

describe('saveBatch: normaliza los huecos', () => {
  const gap = (from: number, to: number, kind: 'gap' | 'listing' = 'gap', k: SeriesKey = key) => ({ ...k, from, to, kind });

  it('un listing con una vela guardada antes pasa a gap', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, { candles: makeCandles(key, T0 + 10 * H, 3), gaps: [gap(T0 + H, T0 + 9 * H, 'listing')] });
    expect(seriesStats(cache, key).gapCount).toBe(0);
    saveBatch(cache, { candles: [makeCandle(key, T0)], gaps: [] });
    expect(seriesStats(cache, key).gapCount).toBe(1);
  });

  it('un listing antes de la primera vela de la serie no se toca', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, { candles: makeCandles(key, T0 + 5 * H, 2), gaps: [gap(T0, T0 + 4 * H, 'listing')] });
    saveBatch(cache, { candles: makeCandles(key, T0 + 7 * H, 3), gaps: [] });
    expect(seriesStats(cache, key).gapCount).toBe(0);
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 10 * H - 1).gaps).toEqual([{ from: T0, to: T0 + 4 * H, kind: 'listing' }]);
  });

  it('une los gap superpuestos y los contiguos en uno solo', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, {
      candles: [makeCandle(key, T0), makeCandle(key, T0 + 9 * H)],
      gaps: [gap(T0 + H, T0 + 4 * H), gap(T0 + 3 * H, T0 + 6 * H), gap(T0 + 7 * H, T0 + 8 * H)],
    });
    expect(seriesStats(cache, key).gapCount).toBe(1);
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 10 * H - 1).gaps).toEqual([{ from: T0 + H, to: T0 + 8 * H, kind: 'gap' }]);
  });

  it('une un gap nuevo con uno ya guardado en otro lote', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, { candles: [makeCandle(key, T0), makeCandle(key, T0 + 9 * H)], gaps: [gap(T0 + 5 * H, T0 + 8 * H)] });
    saveBatch(cache, { candles: [], gaps: [gap(T0 + H, T0 + 4 * H)] });
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 10 * H - 1).gaps).toEqual([{ from: T0 + H, to: T0 + 8 * H, kind: 'gap' }]);
  });

  it('un gap contenido dentro de otro no lo agranda ni lo duplica', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, { candles: [makeCandle(key, T0), makeCandle(key, T0 + 9 * H)], gaps: [gap(T0 + H, T0 + 8 * H), gap(T0 + 3 * H, T0 + 4 * H)] });
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 10 * H - 1).gaps).toEqual([{ from: T0 + H, to: T0 + 8 * H, kind: 'gap' }]);
  });

  it('no une los gap separados por al menos una vela', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, {
      candles: [makeCandle(key, T0), makeCandle(key, T0 + 3 * H), makeCandle(key, T0 + 6 * H)],
      gaps: [gap(T0 + H, T0 + 2 * H), gap(T0 + 4 * H, T0 + 5 * H)],
    });
    expect(seriesStats(cache, key).gapCount).toBe(2);
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 7 * H - 1).gaps).toEqual([
      { from: T0 + H, to: T0 + 2 * H, kind: 'gap' },
      { from: T0 + 4 * H, to: T0 + 5 * H, kind: 'gap' },
    ]);
  });

  it('no mezcla los gap de otro par ni de otra temporalidad', () => {
    const cache = openCandleCache(':memory:');
    const other: SeriesKey = { symbol: 'BTCUSDT', interval: '1h' };
    const fourHours: SeriesKey = { symbol: 'SOLUSDT', interval: '4h' };
    saveBatch(cache, { candles: [], gaps: [gap(T0, T0 + H, 'gap', other), gap(T0 + 2 * H, T0 + 3 * H, 'gap', other)] });
    saveBatch(cache, { candles: [], gaps: [gap(T0, T0, 'gap', fourHours)] });
    saveBatch(cache, { candles: [], gaps: [gap(T0 + 2 * H, T0 + 3 * H, 'gap', key)] });
    // Mismos rangos contiguos, pero en series distintas: cada una conserva lo suyo.
    expect(seriesStats(cache, other).gapCount).toBe(1);
    expect(seriesStats(cache, key).gapCount).toBe(1);
    expect(seriesStats(cache, fourHours).gapCount).toBe(1);
  });

  it('con velas dispersas de otra serie no reclasifica un listing ajeno', () => {
    const cache = openCandleCache(':memory:');
    const other: SeriesKey = { symbol: 'BTCUSDT', interval: '1h' };
    saveBatch(cache, { candles: [], gaps: [gap(T0 + 5 * H, T0 + 6 * H, 'listing', other)] });
    saveBatch(cache, { candles: [makeCandle(key, T0)], gaps: [] });
    expect(loadCandles(cache, 'BTCUSDT', '1h', T0 + 5 * H, T0 + 7 * H - 1).gaps).toEqual([{ from: T0 + 5 * H, to: T0 + 6 * H, kind: 'listing' }]);
  });
});

describe('hasCandleBefore', () => {
  it('dice si hay una vela guardada estrictamente antes de un instante', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, { candles: makeCandles(key, T0 + 5 * H, 2), gaps: [] });
    expect(hasCandleBefore(cache, key, T0 + 5 * H)).toBe(false);
    expect(hasCandleBefore(cache, key, T0 + 5 * H + 1)).toBe(true);
    expect(hasCandleBefore(cache, { symbol: 'BTCUSDT', interval: '1h' }, T0 + 100 * H)).toBe(false);
  });
});

describe('missingRanges', () => {
  it('con la caché vacía devuelve todo el rango alineado como un solo tramo', () => {
    const cache = openCandleCache(':memory:');
    expect(missingRanges(cache, key, T0 + 1, T0 + 6 * H + 1000)).toEqual([{ from: T0 + H, to: T0 + 5 * H }]);
  });

  it('devuelve vacío si el rango es menor a una vela', () => {
    const cache = openCandleCache(':memory:');
    expect(missingRanges(cache, key, T0, T0 + H - 2)).toEqual([]);
  });

  it('devuelve vacío si todo está guardado', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, { candles: makeCandles(key, T0, 5), gaps: [] });
    expect(missingRanges(cache, key, T0, T0 + 5 * H - 1)).toEqual([]);
  });

  it('devuelve solo los tramos que faltan, con las velas contiguas unidas', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, { candles: [makeCandle(key, T0 + 2 * H), makeCandle(key, T0 + 3 * H), makeCandle(key, T0 + 7 * H)], gaps: [] });
    expect(missingRanges(cache, key, T0, T0 + 10 * H - 1)).toEqual([
      { from: T0, to: T0 + H },
      { from: T0 + 4 * H, to: T0 + 6 * H },
      { from: T0 + 8 * H, to: T0 + 9 * H },
    ]);
  });

  it('descuenta los huecos registrados, también los que cubren solo una parte del rango pedido', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, {
      candles: [],
      gaps: [
        { ...key, from: T0 - 5 * H, to: T0 + 2 * H, kind: 'listing' },
        { ...key, from: T0 + 5 * H, to: T0 + 6 * H, kind: 'gap' },
      ],
    });
    expect(missingRanges(cache, key, T0, T0 + 10 * H - 1)).toEqual([
      { from: T0 + 3 * H, to: T0 + 4 * H },
      { from: T0 + 7 * H, to: T0 + 9 * H },
    ]);
  });

  it('un hueco de otra serie no descuenta nada', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, { candles: [], gaps: [{ symbol: 'BTCUSDT', interval: '1h', from: T0, to: T0 + 9 * H, kind: 'gap' }] });
    expect(missingRanges(cache, key, T0, T0 + 3 * H - 1)).toEqual([{ from: T0, to: T0 + 2 * H }]);
  });
});

describe('loadCandles', () => {
  it('devuelve las velas ascendentes con todos sus campos y sin huecos', () => {
    const cache = openCandleCache(':memory:');
    const candles = [makeCandle(key, T0, 0.1234567), makeCandle(key, T0 + H, 187.25), makeCandle(key, T0 + 2 * H, 99.5)];
    saveBatch(cache, { candles: [...candles].reverse(), gaps: [] });
    const loaded = loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 3 * H - 1);
    expect(loaded.gaps).toEqual([]);
    expect(loaded.candles).toEqual(candles);
    expect(loaded.candles[1]).toEqual({
      symbol: 'SOLUSDT',
      interval: '1h',
      openTime: T0 + H,
      closeTime: T0 + 2 * H - 1,
      open: 187.25,
      high: 188.25,
      low: 186.25,
      close: 187.25,
      volume: 10,
      quoteVolume: 1000,
      trades: 5,
    });
  });

  it('solo devuelve las velas del rango pedido', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, { candles: makeCandles(key, T0, 10), gaps: [] });
    const loaded = loadCandles(cache, 'SOLUSDT', '1h', T0 + 2 * H, T0 + 5 * H - 1);
    expect(loaded.candles.map((c) => c.openTime)).toEqual([T0 + 2 * H, T0 + 3 * H, T0 + 4 * H]);
  });

  it('con huecos registrados no falla y los devuelve', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, {
      candles: [...makeCandles(key, T0, 2), ...makeCandles(key, T0 + 4 * H, 2)],
      gaps: [{ ...key, from: T0 + 2 * H, to: T0 + 3 * H, kind: 'gap' }],
    });
    const loaded = loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 6 * H - 1);
    expect(loaded.candles.map((c) => c.openTime)).toEqual([T0, T0 + H, T0 + 4 * H, T0 + 5 * H]);
    expect(loaded.gaps).toEqual([{ from: T0 + 2 * H, to: T0 + 3 * H, kind: 'gap' }]);
  });

  it('devuelve el inicio del histórico como hueco de tipo listing', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, { candles: makeCandles(key, T0 + 2 * H, 2), gaps: [{ ...key, from: T0, to: T0 + H, kind: 'listing' }] });
    const loaded = loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 4 * H - 1);
    expect(loaded.gaps).toEqual([{ from: T0, to: T0 + H, kind: 'listing' }]);
    expect(loaded.candles).toHaveLength(2);
  });

  it('falla con MissingCandlesError y dice qué rango falta', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, { candles: [...makeCandles(key, T0, 2), ...makeCandles(key, T0 + 5 * H, 1)], gaps: [] });
    let error: unknown;
    try {
      loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 6 * H - 1);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(MissingCandlesError);
    const missing = error as MissingCandlesError;
    expect(missing.missing).toEqual([{ from: T0 + 2 * H, to: T0 + 4 * H }]);
    expect(missing.key).toEqual(key);
    expect(missing.message).toContain('SOLUSDT 1h');
    expect(missing.message).toContain('2025-12-01T02:00:00.000Z');
    expect(missing.message).toContain('pnpm candles:sync --symbol SOLUSDT --interval 1h --from 2025-12-01');
  });

  it('el comando del mensaje incluye la temporalidad diaria y el día del primer faltante', () => {
    const cache = openCandleCache(':memory:');
    const day = 24 * H;
    const error = (() => {
      try {
        loadCandles(cache, 'SOLUSDT', '1d', T0 + 2 * day, T0 + 4 * day - 1);
      } catch (e) {
        return e as MissingCandlesError;
      }
      return undefined;
    })();
    expect(error?.message).toContain('pnpm candles:sync --symbol SOLUSDT --interval 1d --from 2025-12-03');
  });

  it('el --from del mensaje es el día del primer faltante: al principio, en el medio y al final del rango, y el comando es válido', () => {
    const day = 24 * H;
    const cases: { name: string; stored: number[]; from: string }[] = [
      { name: 'al principio', stored: [2, 3, 4], from: '2025-12-01' },
      { name: 'en el medio', stored: [0, 1, 4], from: '2025-12-03' },
      { name: 'al final', stored: [0, 1, 2], from: '2025-12-04' },
    ];
    for (const c of cases) {
      const cache = openCandleCache(':memory:');
      const k: SeriesKey = { symbol: 'SOLUSDT', interval: '1d' };
      saveBatch(cache, { candles: c.stored.map((i) => makeCandle(k, T0 + i * day)), gaps: [] });
      let error: MissingCandlesError | undefined;
      try {
        loadCandles(cache, 'SOLUSDT', '1d', T0, T0 + 5 * day - 1);
      } catch (e) {
        error = e as MissingCandlesError;
      }
      const command = `pnpm candles:sync --symbol SOLUSDT --interval 1d --from ${c.from}`;
      expect(error?.message, c.name).toMatch(new RegExp(`${command}$`)); // el comando cierra el mensaje
      // Copiado tal cual (sin "pnpm candles:sync"), lo acepta el parser de argumentos y pide desde ese día.
      const argv = command.replace('pnpm candles:sync ', '').split(' ');
      const request = parseCandlesSyncArgs(argv, { symbols: [], intervals: [] }, Date.UTC(2026, 0, 1));
      expect(request.symbols, c.name).toEqual(['SOLUSDT']);
      expect(request.intervals, c.name).toEqual(['1d']);
      expect(request.from, c.name).toBe(Date.parse(`${c.from}T00:00:00Z`));
    }
  });

  it('con la caché vacía falla pidiendo el rango entero', () => {
    const cache = openCandleCache(':memory:');
    expect(() => loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 3 * H - 1)).toThrow(MissingCandlesError);
  });

  it('resume el mensaje cuando faltan más de 5 rangos', () => {
    const cache = openCandleCache(':memory:');
    const candles = [0, 2, 4, 6, 8, 10, 12, 14].map((i) => makeCandle(key, T0 + i * H));
    saveBatch(cache, { candles, gaps: [] });
    expect(() => loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + 16 * H - 1)).toThrow(/y 3 rangos más/);
  });

  it('un rango vacío o menor a una vela devuelve listas vacías sin fallar', () => {
    const cache = openCandleCache(':memory:');
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0, T0 + H - 2)).toEqual({ candles: [], gaps: [] });
    expect(loadCandles(cache, 'SOLUSDT', '1h', T0 + 5 * H, T0)).toEqual({ candles: [], gaps: [] });
  });

  it('no mezcla velas de otro par ni de otra temporalidad', () => {
    const cache = openCandleCache(':memory:');
    saveBatch(cache, {
      candles: [...makeCandles(key, T0, 2), ...makeCandles({ symbol: 'BTCUSDT', interval: '1h' }, T0, 2)],
      gaps: [],
    });
    expect(loadCandles(cache, 'BTCUSDT', '1h', T0, T0 + 2 * H - 1).candles.every((c) => c.symbol === 'BTCUSDT')).toBe(true);
    expect(() => loadCandles(cache, 'SOLUSDT', '4h', T0, T0 + 4 * H - 1)).toThrow(MissingCandlesError);
  });
});

describe('openCandleCache', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('crea la carpeta y el archivo si no existen, y lo guardado sobrevive al reabrir', () => {
    const root = mkdtempSync(join(tmpdir(), 'candle-cache-'));
    dirs.push(root);
    const path = join(root, 'data', 'candles', 'candles.db');
    const first = openCandleCache(path);
    saveBatch(first, { candles: makeCandles(key, T0, 3), gaps: [{ ...key, from: T0 + 9 * H, to: T0 + 9 * H, kind: 'gap' }] });
    first.close();
    expect(existsSync(path)).toBe(true);

    const second = openCandleCache(path);
    expect(seriesStats(second, key)).toEqual({ totalCandles: 3, firstOpenTime: T0, lastOpenTime: T0 + 2 * H, gapCount: 1 });
    second.close();
  });

  it('abre una base en memoria sin tocar el disco', () => {
    const cache = openCandleCache(':memory:');
    expect(seriesStats(cache, key).totalCandles).toBe(0);
  });
});
