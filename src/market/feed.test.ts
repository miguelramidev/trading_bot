// Tests del feed con el adaptador falso: carga inicial, velas en vivo, huecos, cortes, relleno con velas en medio,
// reintentos, fallo de arranque, aviso de datos detenidos y refresco de filtros. Sin red.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseMarketConfig } from '../config/market.js';
import { INTERVAL_MS, type Candle, type SeriesKey } from '../exchange/types.js';
import { createFakeExchange, makeCandle, makeCandles } from '../../tests/helpers/fake-exchange.js';
import { createMarketFeed, type CandleSource, type MarketFeed } from './feed.js';

const key: SeriesKey = { symbol: 'SOLUSDT', interval: '1h' };
const H = INTERVAL_MS['1h'];
const T0 = Date.UTC(2025, 12 - 1, 1);
const at = (n: number): number => T0 + n * H;

const config = parseMarketConfig({
  symbols: ['SOLUSDT'],
  intervals: ['1h'],
  historyCandles: 5,
  reconnectBaseMs: 10,
  reconnectMaxMs: 100,
  stalledWarnMs: 1000,
  exchangeInfoRefreshMs: 5000,
});

function setup(rest: readonly Candle[] = makeCandles(key, T0, 5)) {
  const exchange = createFakeExchange();
  exchange.setRest(key, rest);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const feed = createMarketFeed({ adapter: exchange, config, logger, random: () => 1 });
  const seen: { openTime: number; source: CandleSource }[] = [];
  feed.onCandleClosed((candle, source) => seen.push({ openTime: candle.openTime, source }));
  return { exchange, logger, feed, seen };
}

/** Mensajes registrados con ese nombre (el segundo argumento de pino). */
function logged(logger: { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> }, msg: string) {
  return [logger.info, logger.warn, logger.error]
    .flatMap((fn) => fn.mock.calls as [Record<string, unknown>, string][])
    .filter(([, m]) => m === msg)
    .map(([context]) => context);
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

let running: MarketFeed | null = null;
async function started(ctx: ReturnType<typeof setup>) {
  running = ctx.feed;
  await ctx.feed.start();
  return ctx;
}

afterEach(async () => {
  vi.useRealTimers();
  await running?.stop();
  running = null;
});

describe('arranque', () => {
  it('carga el historial sin emitir velas, trae filtros y funding y registra market_ready', async () => {
    const { feed, exchange, logger, seen } = await started(setup());
    expect(seen).toEqual([]);
    expect(feed.candles(key)).toHaveLength(5);
    expect(exchange.klinesCalls).toEqual([{ symbol: 'SOLUSDT', interval: '1h', limit: 5 }]);
    expect(exchange.subscribed).toEqual([[key]]);
    expect(feed.filters('SOLUSDT')?.tickDecimals).toBeGreaterThan(0);
    expect(feed.funding('SOLUSDT')?.markPrice).toBeGreaterThan(0);
    const [ready] = logged(logger, 'market_ready');
    expect(ready).toMatchObject({ symbols: ['SOLUSDT'], intervals: ['1h'], series: [{ ...key, candles: 5 }] });
  });

  it('usa el reloj inyectado: sync al arrancar y su diferencia en market_ready', async () => {
    const exchange = createFakeExchange();
    exchange.setRest(key, makeCandles(key, T0, 5));
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const clock = { sync: vi.fn(() => Promise.resolve(42)), offsetMs: 42 };
    const feed = createMarketFeed({ adapter: exchange, config, logger, clock });
    running = feed;
    await feed.start();
    expect(clock.sync).toHaveBeenCalledTimes(1);
    expect(logged(logger, 'market_ready')[0]).toMatchObject({ clockOffsetMs: 42 });
  });

  it('las velas que llegan por websocket durante la carga inicial se emiten una vez, después de la carga', async () => {
    const ctx = setup();
    ctx.exchange.duringKlines = () => ctx.exchange.fire(makeCandle(key, at(5)));
    await started(ctx);
    expect(ctx.seen).toEqual([{ openTime: at(5), source: 'ws' }]);
    expect(ctx.feed.candles(key).map((c) => c.openTime)).toEqual([at(1), at(2), at(3), at(4), at(5)]);
  });

  it('si falla el REST, registra market_start_failed con el paso, cierra el websocket y rechaza', async () => {
    const ctx = setup();
    ctx.exchange.failKlines(1);
    await expect(ctx.feed.start()).rejects.toThrow('fallo de prueba del REST');
    expect(logged(ctx.logger, 'market_start_failed')[0]).toMatchObject({ step: 'klines SOLUSDT|1h' });
    expect(ctx.exchange.closed).toBe(true);
  });

  it('si un par no existe, falla en exchange_info', async () => {
    const exchange = createFakeExchange();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const feed = createMarketFeed({
      adapter: exchange,
      config: parseMarketConfig({ symbols: ['NOEXISTEUSDT'], intervals: ['1h'] }),
      logger,
    });
    await expect(feed.start()).rejects.toThrow('NOEXISTEUSDT');
    expect(logged(logger, 'market_start_failed')[0]).toMatchObject({ step: 'exchange_info' });
  });

  it('un corte y una reconexión durante la carga inicial rellenan apenas termina', async () => {
    const ctx = setup();
    let first = true;
    ctx.exchange.duringKlines = () => {
      if (!first) return;
      first = false;
      ctx.exchange.cut();
      ctx.exchange.reconnect();
    };
    await started(ctx);
    await flush();
    expect(ctx.exchange.klinesCalls).toHaveLength(2);
    expect(logged(ctx.logger, 'gap_filled')).toHaveLength(1);
  });
});

describe('velas en vivo', () => {
  it('emite cada vela nueva una vez y en orden, con source ws, e ignora duplicados', async () => {
    const { exchange, seen } = await started(setup());
    exchange.fire(makeCandle(key, at(5)));
    exchange.fire(makeCandle(key, at(5)));
    exchange.fire(makeCandle(key, at(6)));
    exchange.fire(makeCandle(key, at(2)));
    expect(seen).toEqual([
      { openTime: at(5), source: 'ws' },
      { openTime: at(6), source: 'ws' },
    ]);
  });

  it('guarda como máximo historyCandles velas por serie', async () => {
    const { feed, exchange } = await started(setup());
    for (let n = 5; n < 12; n++) exchange.fire(makeCandle(key, at(n)));
    expect(feed.candles(key).map((c) => c.openTime)).toEqual([at(7), at(8), at(9), at(10), at(11)]);
  });

  it('una vela de una serie desconocida se ignora', async () => {
    const { exchange, seen, feed } = await started(setup());
    exchange.fire(makeCandle({ symbol: 'XRPUSDT', interval: '1h' }, at(5)));
    expect(seen).toEqual([]);
    expect(feed.candles(key)).toHaveLength(5);
  });

  it('un listener que lanza no rompe el feed ni a los demás oyentes', async () => {
    const ctx = setup();
    ctx.feed.onCandleClosed(() => {
      throw new Error('boom');
    });
    await started(ctx);
    ctx.exchange.fire(makeCandle(key, at(5)));
    expect(ctx.seen).toHaveLength(1);
    expect(logged(ctx.logger, 'candle_listener_failed')).toHaveLength(1);
  });
});

describe('huecos', () => {
  it('una vela que deja un hueco dispara el relleno por REST y la secuencia queda contigua', async () => {
    const ctx = await started(setup());
    // El websocket "perdió" la vela 5; el REST la tiene.
    ctx.exchange.addRest(key, [makeCandle(key, at(5)), makeCandle(key, at(6))]);
    ctx.exchange.fire(makeCandle(key, at(6)));
    await flush();
    expect(ctx.seen.map((s) => s.openTime)).toEqual([at(5), at(6)]);
    expect(ctx.seen.map((s) => s.source)).toEqual(['rest', 'rest']);
    expect(ctx.exchange.klinesCalls.at(-1)).toMatchObject({ startTime: at(5) });
    expect(logged(ctx.logger, 'gap_detected')).toHaveLength(1);
    // Vuelve a estar en vivo.
    ctx.exchange.fire(makeCandle(key, at(7)));
    expect(ctx.seen.at(-1)).toEqual({ openTime: at(7), source: 'ws' });
  });
});

describe('cortes y reconexión', () => {
  it('rellena lo perdido, sin repetir la vela que llegó por websocket durante el corte', async () => {
    const ctx = await started(setup());
    ctx.exchange.cut();
    ctx.exchange.fire(makeCandle(key, at(6))); // llega con el serie en syncing: va al buffer
    expect(ctx.seen).toEqual([]);
    ctx.exchange.addRest(key, [makeCandle(key, at(5)), makeCandle(key, at(6))]);
    ctx.exchange.reconnect();
    await flush();
    expect(ctx.seen.map((s) => s.openTime)).toEqual([at(5), at(6)]);
    const [filled] = logged(ctx.logger, 'gap_filled');
    expect(filled).toMatchObject({ symbol: 'SOLUSDT', interval: '1h', count: 2, from: new Date(at(4)).toISOString() });
  });

  it('una vela que llega durante el relleno queda en el buffer y se fusiona sin duplicarse', async () => {
    const ctx = await started(setup());
    ctx.exchange.cut();
    ctx.exchange.addRest(key, [makeCandle(key, at(5)), makeCandle(key, at(6))]);
    ctx.exchange.duringKlines = () => {
      ctx.exchange.fire(makeCandle(key, at(6))); // también está en el REST
      ctx.exchange.fire(makeCandle(key, at(7))); // solo en el websocket
    };
    ctx.exchange.reconnect();
    await flush();
    expect(ctx.seen.map((s) => s.openTime)).toEqual([at(5), at(6), at(7)]);
    expect(ctx.seen.map((s) => s.source)).toEqual(['rest', 'rest', 'ws']);
  });

  it('con una reconexión sin nada que rellenar registra gap_filled con cantidad 0', async () => {
    const ctx = await started(setup());
    ctx.exchange.cut();
    ctx.exchange.reconnect();
    await flush();
    expect(logged(ctx.logger, 'gap_filled')[0]).toMatchObject({ count: 0 });
    expect(ctx.seen).toEqual([]);
  });

  it('una reconexión mientras hay un relleno en curso lo repite y no corre dos a la vez', async () => {
    const ctx = await started(setup());
    ctx.exchange.cut();
    let inFlight = 0;
    let maxInFlight = 0;
    const original = ctx.exchange.getKlines.bind(ctx.exchange);
    ctx.exchange.getKlines = async (...args) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        return await original(...args);
      } finally {
        inFlight -= 1;
      }
    };
    ctx.exchange.reconnect();
    ctx.exchange.addRest(key, [makeCandle(key, at(5))]);
    ctx.exchange.reconnect();
    await flush();
    await flush();
    expect(maxInFlight).toBe(1);
    expect(ctx.seen.map((s) => s.openTime)).toEqual([at(5)]);
  });

  it('si el hueco supera historyCandles recarga la serie entera', async () => {
    const ctx = await started(setup());
    ctx.exchange.cut();
    ctx.exchange.addRest(key, makeCandles(key, at(5), 10)); // 10 velas nuevas, el tope es 5
    ctx.exchange.reconnect();
    await flush();
    expect(ctx.exchange.klinesCalls.at(-1)).toEqual({ symbol: 'SOLUSDT', interval: '1h', limit: 5 });
    expect(ctx.feed.candles(key).map((c) => c.openTime)).toEqual([at(10), at(11), at(12), at(13), at(14)]);
  });

  it('si el relleno falla, reintenta con backoff y termina rellenando', async () => {
    vi.useFakeTimers();
    const ctx = await started(setup());
    ctx.exchange.cut();
    ctx.exchange.addRest(key, [makeCandle(key, at(5))]);
    ctx.exchange.failKlines(2);
    ctx.exchange.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(logged(ctx.logger, 'gap_fill_failed')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10); // intento 0: 10 ms
    expect(logged(ctx.logger, 'gap_fill_failed')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(20); // intento 1: 20 ms
    expect(logged(ctx.logger, 'gap_filled')).toHaveLength(1);
    expect(ctx.seen).toEqual([{ openTime: at(5), source: 'rest' }]);
  });

  it('durante el reintento las velas del websocket siguen llegando al buffer', async () => {
    vi.useFakeTimers();
    const ctx = await started(setup());
    ctx.exchange.cut();
    ctx.exchange.addRest(key, [makeCandle(key, at(5))]);
    ctx.exchange.failKlines(1);
    ctx.exchange.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    ctx.exchange.fire(makeCandle(key, at(6)));
    expect(ctx.seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(10);
    expect(ctx.seen.map((s) => s.openTime)).toEqual([at(5), at(6)]);
  });

  it('registra market_data_stalled una sola vez si la caída supera stalledWarnMs', async () => {
    vi.useFakeTimers();
    const ctx = await started(setup());
    ctx.exchange.cut('uno');
    ctx.exchange.cut('dos');
    await vi.advanceTimersByTimeAsync(999);
    expect(logged(ctx.logger, 'market_data_stalled')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(logged(ctx.logger, 'market_data_stalled')).toHaveLength(1);
  });

  it('no registra market_data_stalled si vuelve a tiempo', async () => {
    vi.useFakeTimers();
    const ctx = await started(setup());
    ctx.exchange.cut();
    await vi.advanceTimersByTimeAsync(500);
    ctx.exchange.reconnect();
    await vi.advanceTimersByTimeAsync(5000);
    expect(logged(ctx.logger, 'market_data_stalled')).toHaveLength(0);
  });
});

describe('refresco y cierre', () => {
  it('cada exchangeInfoRefreshMs vuelve a pedir los filtros y resincroniza el reloj', async () => {
    vi.useFakeTimers();
    const exchange = createFakeExchange();
    exchange.setRest(key, makeCandles(key, T0, 5));
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const clock = { sync: vi.fn(() => Promise.resolve(0)), offsetMs: 0 };
    const info = vi.spyOn(exchange, 'getExchangeInfo');
    const feed = createMarketFeed({ adapter: exchange, config, logger, clock });
    running = feed;
    await feed.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(info).toHaveBeenCalledTimes(2);
    expect(clock.sync).toHaveBeenCalledTimes(2);
  });

  it('si el refresco falla, deja un warn y sigue con los filtros anteriores', async () => {
    vi.useFakeTimers();
    const ctx = setup();
    const info = vi.spyOn(ctx.exchange, 'getExchangeInfo');
    await started(ctx);
    info.mockRejectedValueOnce(new Error('sin red'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(logged(ctx.logger, 'exchange_info_refresh_failed')[0]).toMatchObject({ error: 'sin red' });
    expect(ctx.feed.filters('SOLUSDT')).toBeDefined();
  });

  it('stop() cierra la suscripción y apaga los timers; después ignora velas', async () => {
    vi.useFakeTimers();
    const ctx = await started(setup());
    ctx.exchange.cut();
    await ctx.feed.stop();
    expect(ctx.exchange.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    ctx.exchange.fire(makeCandle(key, at(5)));
    expect(ctx.seen).toEqual([]);
  });
});

describe('peso, cierre y caídas sin datos', () => {
  it('al reconectar rellena las series en serie y pide solo el tamaño del hueco', async () => {
    const symbols = ['SOLUSDT', 'XRPUSDT', 'BNBUSDT'];
    const multi = parseMarketConfig({ symbols, intervals: ['1h'], historyCandles: 1000, reconnectBaseMs: 10, reconnectMaxMs: 100 });
    const exchange = createFakeExchange();
    for (const symbol of symbols) exchange.setRest({ symbol, interval: '1h' }, makeCandles({ symbol, interval: '1h' }, T0, 1000));
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    let nowMs = at(1000) + 60_000;
    const clock = { sync: vi.fn(() => Promise.resolve(0)), offsetMs: 0, now: () => nowMs };
    const feed = createMarketFeed({ adapter: exchange, config: multi, logger, clock });
    running = feed;
    await feed.start();
    exchange.klinesCalls.length = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    const original = exchange.getKlines.bind(exchange);
    exchange.getKlines = async (...args) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        return await original(...args);
      } finally {
        inFlight -= 1;
      }
    };
    nowMs = at(1000) + 2 * H + 60_000; // faltan 2 velas
    exchange.cut();
    exchange.reconnect();
    await flush();
    await flush();
    expect(maxInFlight).toBe(1);
    expect(exchange.klinesCalls.map((c) => c.symbol)).toEqual(symbols);
    expect(exchange.klinesCalls.every((c) => c.limit === 5)).toBe(true); // última vela en at(999): ceil(3,0167 h / 1 h) + 1 = 5
  });

  it('un corte seguido de aperturas sin datos (sin onOpen) emite un único market_data_stalled', async () => {
    vi.useFakeTimers();
    const ctx = await started(setup());
    for (let i = 0; i < 10; i++) {
      ctx.exchange.cut('stale');
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(logged(ctx.logger, 'market_data_stalled')).toHaveLength(1);
  });

  it('después de stop() un relleno en vuelo no emite velas ni deja esperas colgadas', async () => {
    vi.useFakeTimers();
    const ctx = await started(setup());
    ctx.exchange.cut();
    ctx.exchange.addRest(key, [makeCandle(key, at(5))]);
    ctx.exchange.failKlines(1);
    ctx.exchange.reconnect();
    await vi.advanceTimersByTimeAsync(0); // el primer intento falló y está esperando el backoff
    await ctx.feed.stop();
    ctx.exchange.addRest(key, [makeCandle(key, at(6))]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ctx.seen).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(ctx.exchange.klinesCalls).toHaveLength(2); // el de arranque y el que falló: no reintentó
  });

  it('si un relleno falla después de stop() no registra gap_fill_failed ni deja timers', async () => {
    vi.useFakeTimers();
    const exchange = createFakeExchange();
    exchange.setRest(key, makeCandles(key, T0, 5));
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    let fail: (error: Error) => void = () => undefined;
    let hold = false;
    const adapter = {
      ...exchange,
      getKlines: (...args: Parameters<typeof exchange.getKlines>) =>
        hold ? new Promise<never>((_resolve, reject) => (fail = reject)) : exchange.getKlines(...args),
    };
    const feed = createMarketFeed({ adapter, config, logger, random: () => 1 });
    running = feed;
    await feed.start();
    hold = true;
    exchange.cut();
    exchange.reconnect();
    await vi.advanceTimersByTimeAsync(0); // el relleno está esperando la respuesta del REST
    await feed.stop();
    fail(new Error('sin red'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(logged(logger, 'gap_fill_failed')).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
