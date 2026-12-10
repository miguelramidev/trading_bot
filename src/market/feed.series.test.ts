// Tests del feed con varias series a la vez (5 pares x 1h/4h), relleno de varias velas con su source, un escenario largo
// con cortes y huecos, pasos de market_start_failed y caída/vuelta a live con un solo onDown por caída. Sin red.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultMarketConfig, parseMarketConfig } from '../config/market.js';
import { INTERVAL_MS, type Candle, type SeriesKey } from '../exchange/types.js';
import { createFakeExchange, makeCandle, makeCandles } from '../../tests/helpers/fake-exchange.js';
import { createMarketFeed, type CandleSource, type MarketFeed } from './feed.js';

const H = INTERVAL_MS['1h'];
const H4 = INTERVAL_MS['4h'];
const T0 = Date.UTC(2025, 12 - 1, 1); // medianoche UTC: múltiplo de 1h y de 4h
const SYMBOLS = ['SOLUSDT', 'XRPUSDT', 'BNBUSDT', 'NEARUSDT', 'AAVEUSDT'];

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function newLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function logged(logger: ReturnType<typeof newLogger>, msg: string) {
  return [logger.info, logger.warn, logger.error]
    .flatMap((fn) => fn.mock.calls as [Record<string, unknown>, string][])
    .filter(([, m]) => m === msg)
    .map(([context]) => context);
}

interface Seen {
  symbol: string;
  interval: string;
  openTime: number;
  source: CandleSource;
}

let running: MarketFeed | null = null;
afterEach(async () => {
  vi.useRealTimers();
  await running?.stop();
  running = null;
});

describe('varias series a la vez (5 pares x 1h y 4h)', () => {
  const config = parseMarketConfig({
    symbols: SYMBOLS,
    intervals: ['1h', '4h'],
    historyCandles: 5,
    reconnectBaseMs: 10,
    reconnectMaxMs: 100,
    stalledWarnMs: 1000,
  });
  const keys: SeriesKey[] = SYMBOLS.flatMap((symbol) => (['1h', '4h'] as const).map((interval) => ({ symbol, interval })));
  const step = (key: { interval: string }): number => (key.interval === '1h' ? H : H4);

  async function startAll() {
    const exchange = createFakeExchange();
    for (const key of keys) exchange.setRest(key, makeCandles(key, T0, 5));
    const logger = newLogger();
    const feed = createMarketFeed({ adapter: exchange, config, logger, random: () => 1 });
    running = feed;
    const seen: Seen[] = [];
    feed.onCandleClosed((c, source) => seen.push({ symbol: c.symbol, interval: c.interval, openTime: c.openTime, source }));
    await feed.start();
    return { exchange, logger, feed, seen };
  }

  it('suscribe las 10 series, carga cada una con 5 velas y trae los filtros de los 5 pares', async () => {
    const { exchange, feed, logger, seen } = await startAll();
    expect(exchange.subscribed).toHaveLength(1);
    expect(exchange.subscribed[0]).toEqual(keys);
    for (const key of keys) {
      expect(feed.candles(key).map((c) => c.openTime)).toEqual([0, 1, 2, 3, 4].map((n) => T0 + n * step(key)));
    }
    for (const symbol of SYMBOLS) expect(feed.filters(symbol)?.symbol).toBe(symbol);
    expect(seen).toEqual([]);
    expect(logged(logger, 'market_ready')[0]).toMatchObject({ symbols: SYMBOLS, intervals: ['1h', '4h'] });
  });

  it('con velas mezcladas entre series, cada serie recibe las suyas en orden y sin repetidos', async () => {
    const { exchange, feed, seen } = await startAll();
    // Orden de llegada escrito a mano: mezcla pares y temporalidades, con repetidos y una vieja.
    const arrivals: [string, '1h' | '4h', number][] = [
      ['XRPUSDT', '1h', 5],
      ['SOLUSDT', '4h', 5],
      ['XRPUSDT', '1h', 5], // repetida
      ['AAVEUSDT', '1h', 5],
      ['SOLUSDT', '1h', 5],
      ['SOLUSDT', '1h', 6],
      ['NEARUSDT', '4h', 5],
      ['SOLUSDT', '4h', 6],
      ['BNBUSDT', '1h', 2], // vieja: se ignora
      ['XRPUSDT', '1h', 6],
      ['SOLUSDT', '1h', 7],
    ];
    for (const [symbol, interval, n] of arrivals) {
      const key = { symbol, interval };
      exchange.fire(makeCandle(key, T0 + n * step(key)));
    }
    expect(seen.map((s) => `${s.symbol}|${s.interval}|${(s.openTime - T0) / step(s)}|${s.source}`)).toEqual([
      'XRPUSDT|1h|5|ws',
      'SOLUSDT|4h|5|ws',
      'AAVEUSDT|1h|5|ws',
      'SOLUSDT|1h|5|ws',
      'SOLUSDT|1h|6|ws',
      'NEARUSDT|4h|5|ws',
      'SOLUSDT|4h|6|ws',
      'XRPUSDT|1h|6|ws',
      'SOLUSDT|1h|7|ws',
    ]);
    // Las series que no recibieron nada no cambian.
    expect(feed.candles({ symbol: 'BNBUSDT', interval: '1h' }).map((c) => c.openTime)).toEqual([0, 1, 2, 3, 4].map((n) => T0 + n * H));
    // El tope por serie es 5: la de SOL 1h tiene 3..7.
    expect(feed.candles({ symbol: 'SOLUSDT', interval: '1h' }).map((c) => c.openTime)).toEqual([3, 4, 5, 6, 7].map((n) => T0 + n * H));
  });

  it('un corte con las 10 series rellena cada una con su temporalidad y emite cada vela una vez', async () => {
    const { exchange, feed, seen, logger } = await startAll();
    exchange.cut();
    for (const key of keys) {
      exchange.addRest(key, [makeCandle(key, T0 + 5 * step(key)), makeCandle(key, T0 + 6 * step(key))]);
    }
    exchange.reconnect();
    await flush();
    await flush();
    expect(seen).toHaveLength(20);
    for (const key of keys) {
      const own = seen.filter((s) => s.symbol === key.symbol && s.interval === key.interval);
      expect(own.map((s) => s.openTime)).toEqual([T0 + 5 * step(key), T0 + 6 * step(key)]);
      expect(own.every((s) => s.source === 'rest')).toBe(true);
      expect(feed.candles(key).at(-1)?.openTime).toBe(T0 + 6 * step(key));
    }
    expect(logged(logger, 'gap_filled')).toHaveLength(10);
    // Cada serie volvió a live.
    exchange.fire(makeCandle(keys[3]!, T0 + 7 * step(keys[3]!)));
    expect(seen.at(-1)).toMatchObject({ symbol: 'XRPUSDT', interval: '4h', source: 'ws' });
  });
});

describe('source en un relleno de varias velas', () => {
  const key: SeriesKey = { symbol: 'SOLUSDT', interval: '1h' };
  const config = parseMarketConfig({ symbols: ['SOLUSDT'], intervals: ['1h'], historyCandles: 20, reconnectBaseMs: 10, reconnectMaxMs: 100 });

  it('todas las velas que vienen del REST son rest y solo las que quedaron en el buffer del ws y no estaban son ws', async () => {
    const exchange = createFakeExchange();
    exchange.setRest(key, makeCandles(key, T0, 5));
    const logger = newLogger();
    const feed = createMarketFeed({ adapter: exchange, config, logger });
    running = feed;
    const seen: { n: number; source: CandleSource }[] = [];
    feed.onCandleClosed((c, source) => seen.push({ n: (c.openTime - T0) / H, source }));
    await feed.start();
    exchange.cut();
    exchange.fire(makeCandle(key, T0 + 7 * H)); // ws: también está en el REST
    exchange.fire(makeCandle(key, T0 + 8 * H)); // ws: no está en el REST
    exchange.fire(makeCandle(key, T0 + 9 * H)); // ws: no está en el REST
    exchange.addRest(key, makeCandles(key, T0 + 5 * H, 3)); // REST: 5, 6, 7
    exchange.reconnect();
    await flush();
    expect(seen).toEqual([
      { n: 5, source: 'rest' },
      { n: 6, source: 'rest' },
      { n: 7, source: 'rest' },
      { n: 8, source: 'ws' },
      { n: 9, source: 'ws' },
    ]);
    expect(feed.candles(key).map((c) => (c.openTime - T0) / H)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('un hueco detectado por una vela en vivo se rellena con source rest y la vela que lo disparó no se repite', async () => {
    const exchange = createFakeExchange();
    exchange.setRest(key, makeCandles(key, T0, 5));
    const feed = createMarketFeed({ adapter: exchange, config, logger: newLogger() });
    running = feed;
    const seen: { n: number; source: CandleSource }[] = [];
    feed.onCandleClosed((c, source) => seen.push({ n: (c.openTime - T0) / H, source }));
    await feed.start();
    exchange.addRest(key, makeCandles(key, T0 + 5 * H, 4)); // REST: 5, 6, 7, 8
    exchange.fire(makeCandle(key, T0 + 8 * H)); // el ws perdió 5, 6 y 7
    await flush();
    expect(seen).toEqual([
      { n: 5, source: 'rest' },
      { n: 6, source: 'rest' },
      { n: 7, source: 'rest' },
      { n: 8, source: 'rest' },
    ]);
  });
});

describe('escenario largo con cortes y velas perdidas', () => {
  it('por cada serie la secuencia de candle_closed queda contigua, sin repetidos ni saltos', async () => {
    const config = parseMarketConfig({
      symbols: ['SOLUSDT', 'XRPUSDT'],
      intervals: ['1h', '4h'],
      historyCandles: 5,
      reconnectBaseMs: 10,
      reconnectMaxMs: 100,
    });
    const keys: SeriesKey[] = [
      { symbol: 'SOLUSDT', interval: '1h' },
      { symbol: 'SOLUSDT', interval: '4h' },
      { symbol: 'XRPUSDT', interval: '1h' },
      { symbol: 'XRPUSDT', interval: '4h' },
    ];
    const stepOf = (key: SeriesKey): number => INTERVAL_MS[key.interval];
    const exchange = createFakeExchange();
    for (const key of keys) exchange.setRest(key, makeCandles(key, T0, 5));
    const logger = newLogger();
    const feed = createMarketFeed({ adapter: exchange, config, logger, random: () => 1 });
    running = feed;
    const seen: Seen[] = [];
    feed.onCandleClosed((c, source) => seen.push({ symbol: c.symbol, interval: c.interval, openTime: c.openTime, source }));
    await feed.start();

    const LAST = 39;
    for (let n = 5; n <= LAST; n++) {
      for (const key of keys) exchange.addRest(key, [makeCandle(key, T0 + n * stepOf(key))]);
      if (n % 7 === 0) {
        exchange.cut(); // la vela n se pierde por el corte
      } else if (n % 7 === 1) {
        exchange.reconnect();
        for (const key of keys) exchange.fire(makeCandle(key, T0 + n * stepOf(key)));
        await flush();
        await flush();
      } else if (n % 11 === 0) {
        // el websocket se la "come" sin avisar: el hueco se detecta con la siguiente
      } else {
        for (const key of keys) exchange.fire(makeCandle(key, T0 + n * stepOf(key)));
      }
    }
    // Una última vela en vivo, para cerrar cualquier hueco pendiente (n = 39 es 39 % 7 = 4: ya se disparó).
    await flush();
    await flush();

    for (const key of keys) {
      const own = seen.filter((s) => s.symbol === key.symbol && s.interval === key.interval);
      const expected = Array.from({ length: LAST - 4 }, (_, i) => T0 + (5 + i) * stepOf(key));
      expect(own.map((s) => s.openTime)).toEqual(expected);
      expect(feed.candles(key).map((c) => c.openTime)).toEqual([35, 36, 37, 38, 39].map((n) => T0 + n * stepOf(key)));
    }
    expect(seen).toHaveLength(keys.length * (LAST - 4));
    expect(logged(logger, 'gap_fill_failed')).toHaveLength(0);
    expect(logged(logger, 'gap_detected').length).toBeGreaterThan(0);
  });
});

describe('market_start_failed lleva el paso donde falló', () => {
  const config = parseMarketConfig({ symbols: ['SOLUSDT', 'XRPUSDT'], intervals: ['1h', '4h'], historyCandles: 5 });

  function build(clock?: { sync: () => Promise<number>; offsetMs: number }) {
    const exchange = createFakeExchange();
    for (const symbol of config.symbols) {
      for (const interval of config.intervals) exchange.setRest({ symbol, interval }, makeCandles({ symbol, interval }, T0, 5));
    }
    const logger = newLogger();
    const feed = createMarketFeed({ adapter: exchange, config, logger, ...(clock === undefined ? {} : { clock }) });
    running = feed;
    return { exchange, logger, feed };
  }

  it('step clock si falla la sincronización del reloj, sin llegar a suscribirse', async () => {
    const { exchange, logger, feed } = build({ sync: () => Promise.reject(new Error('reloj roto')), offsetMs: 0 });
    await expect(feed.start()).rejects.toThrow('reloj roto');
    expect(logged(logger, 'market_start_failed')).toEqual([{ step: 'clock', error: 'reloj roto' }]);
    expect(exchange.subscribed).toEqual([]);
    expect(logged(logger, 'market_ready')).toEqual([]);
  });

  it('step funding si falla el funding', async () => {
    const { exchange, logger, feed } = build();
    exchange.getFunding = () => Promise.reject(new Error('funding caído'));
    await expect(feed.start()).rejects.toThrow('funding caído');
    expect(logged(logger, 'market_start_failed')).toEqual([{ step: 'funding', error: 'funding caído' }]);
    expect(exchange.subscribed).toEqual([]);
  });

  it('step subscribe si falla abrir el websocket', async () => {
    const { exchange, logger, feed } = build();
    exchange.subscribeKlines = () => {
      throw new Error('url inválida');
    };
    await expect(feed.start()).rejects.toThrow('url inválida');
    expect(logged(logger, 'market_start_failed')).toEqual([{ step: 'subscribe', error: 'url inválida' }]);
  });

  it('step klines <par|temporalidad> con la serie exacta que falló y cierra el websocket', async () => {
    const { exchange, logger, feed } = build();
    const original = exchange.getKlines.bind(exchange);
    exchange.getKlines = (symbol, interval, opts) =>
      symbol === 'XRPUSDT' && interval === '1h' ? Promise.reject(new Error('429 simulado')) : original(symbol, interval, opts);
    await expect(feed.start()).rejects.toThrow('429 simulado');
    expect(logged(logger, 'market_start_failed')).toEqual([{ step: 'klines XRPUSDT|1h', error: '429 simulado' }]);
    expect(exchange.closed).toBe(true);
    expect(logged(logger, 'market_ready')).toEqual([]);
  });

  it('tras un arranque fallido ignora las velas que lleguen por el websocket', async () => {
    const { exchange, logger, feed } = build();
    exchange.failKlines(1);
    await expect(feed.start()).rejects.toThrow();
    const seen: number[] = [];
    feed.onCandleClosed((c) => seen.push(c.openTime));
    exchange.fire(makeCandle({ symbol: 'SOLUSDT', interval: '1h' }, T0 + 5 * H));
    expect(seen).toEqual([]);
    expect(logged(logger, 'market_start_failed')).toHaveLength(1);
  });
});

describe('caída con un solo onDown por caída: market_data_stalled y vuelta a live', () => {
  const key: SeriesKey = { symbol: 'SOLUSDT', interval: '1h' };
  const config = parseMarketConfig({
    symbols: ['SOLUSDT'],
    intervals: ['1h'],
    historyCandles: 5,
    reconnectBaseMs: 10,
    reconnectMaxMs: 100,
    stalledWarnMs: 1000,
    exchangeInfoRefreshMs: 600_000,
  });

  async function started() {
    vi.useFakeTimers();
    const exchange = createFakeExchange();
    exchange.setRest(key, makeCandles(key, T0, 5));
    const logger = newLogger();
    const feed = createMarketFeed({ adapter: exchange, config, logger, random: () => 1 });
    running = feed;
    const seen: { n: number; source: CandleSource }[] = [];
    feed.onCandleClosed((c: Candle, source) => seen.push({ n: (c.openTime - T0) / H, source }));
    await feed.start();
    return { exchange, logger, feed, seen };
  }

  it('una caída larga con un solo onDown avisa market_data_stalled una vez, con el motivo, y no repite', async () => {
    const { exchange, logger } = await started();
    exchange.cut('ws cerrado 1006');
    await vi.advanceTimersByTimeAsync(999);
    expect(logged(logger, 'market_data_stalled')).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(logged(logger, 'market_data_stalled')).toEqual([{ stalledWarnMs: 1000, reason: 'ws cerrado 1006' }]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(logged(logger, 'market_data_stalled')).toHaveLength(1);
  });

  it('durante la caída no emite nada; al volver rellena y la serie sigue en vivo con source ws', async () => {
    const { exchange, logger, seen } = await started();
    exchange.cut();
    await vi.advanceTimersByTimeAsync(1500);
    exchange.fire(makeCandle(key, T0 + 7 * H)); // llega mientras la serie está syncing: espera en el buffer
    expect(seen).toEqual([]);
    exchange.addRest(key, makeCandles(key, T0 + 5 * H, 2)); // REST: 5, 6
    exchange.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([
      { n: 5, source: 'rest' },
      { n: 6, source: 'rest' },
      { n: 7, source: 'ws' },
    ]);
    exchange.fire(makeCandle(key, T0 + 8 * H));
    expect(seen.at(-1)).toEqual({ n: 8, source: 'ws' });
    expect(logged(logger, 'gap_filled')).toHaveLength(1);
  });

  it('después de volver, una segunda caída vuelve a avisar market_data_stalled (una vez más)', async () => {
    const { exchange, logger } = await started();
    exchange.cut('primera');
    await vi.advanceTimersByTimeAsync(1500);
    exchange.reconnect();
    await vi.advanceTimersByTimeAsync(5000);
    expect(logged(logger, 'market_data_stalled')).toHaveLength(1);
    exchange.cut('segunda');
    await vi.advanceTimersByTimeAsync(1000);
    const stalled = logged(logger, 'market_data_stalled');
    expect(stalled).toHaveLength(2);
    expect(stalled[1]).toMatchObject({ reason: 'segunda' });
  });

  it('si la reconexión llega antes de stalledWarnMs no queda ningún timer de aviso pendiente', async () => {
    const { exchange, logger } = await started();
    exchange.cut();
    await vi.advanceTimersByTimeAsync(300);
    exchange.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(logged(logger, 'market_data_stalled')).toEqual([]);
    expect(logged(logger, 'gap_filled')).toHaveLength(1);
  });

  it('la configuración por defecto es la de 5 pares y 3 temporalidades (15 series)', () => {
    expect(defaultMarketConfig.symbols).toHaveLength(5);
    expect(defaultMarketConfig.intervals).toEqual(['1h', '4h', '1d']);
  });
});
