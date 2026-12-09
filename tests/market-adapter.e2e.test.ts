// Prueba de punta a punta el adaptador real de Binance (reloj, REST y control de peso reales; SDK falso) junto con el feed
// y un servidor websocket en 127.0.0.1. Cubre: pedido de hora lento, baneo 418, socket sin datos (market_data_stalled),
// mensajes inválidos y relleno en serie con `limit` chico tras una reconexión. Sin red real ni base de datos.
import { readFileSync } from 'node:fs';
import { NetworkError, RateLimitBanError } from '@binance/derivatives-trading-usds-futures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseMarketConfig } from '../src/config/market.js';
import { createBinanceAdapter } from '../src/exchange/binance-adapter.js';
import type { KlineSubscription } from '../src/exchange/types.js';
import { createMarketFeed, type MarketFeed } from '../src/market/feed.js';
import { startFakeWsServer, type FakeWsServer } from './helpers/fake-ws-server.js';

const fakeSdk = vi.hoisted(() => ({
  checkServerTime: vi.fn(),
  exchangeInformation: vi.fn(),
  markPrice: vi.fn(),
  klineCandlestickData: vi.fn(),
}));

vi.mock('../src/exchange/rest.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/exchange/rest.js')>();
  return { ...original, createBinanceReadClient: () => fakeSdk };
});

const H = 3_600_000;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/binance/${name}`, import.meta.url), 'utf8'));
}

function res(data: unknown) {
  return { data: () => Promise.resolve(data as never), status: 200, headers: {}, rateLimits: [] };
}

/** Fila de klines de Binance (1h) que abre en `openTime`. */
function row(openTime: number): unknown[] {
  return [openTime, '1.0', '2.0', '0.5', '1.5', '10', openTime + H - 1, '15', 7, '0', '0', '0'];
}

function warned(message: string): unknown[][] {
  return logger.warn.mock.calls.filter(([, m]) => m === message);
}

beforeEach(() => {
  vi.clearAllMocks();
  fakeSdk.checkServerTime.mockReset();
  fakeSdk.exchangeInformation.mockReset();
  fakeSdk.markPrice.mockReset();
  fakeSdk.klineCandlestickData.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('adaptador real: pedido de hora lento', () => {
  it('un pedido de hora que tarda 40 s no adelanta el reloj y una vela abierta no entra por getKlines', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const base = Date.UTC(2025, 11, 1, 12, 0, 0);
    vi.setSystemTime(base);
    fakeSdk.checkServerTime.mockImplementation(() => {
      vi.setSystemTime(base + 40_000); // el pedido tarda 40 s y el servidor contesta con la hora real al final
      return Promise.resolve(res({ serverTime: base + 40_000 }));
    });
    const config = parseMarketConfig({ symbols: ['SOLUSDT'], intervals: ['1h'], restMaxRetries: 0 });
    const adapter = createBinanceAdapter(config, logger);

    await adapter.clock.sync();
    vi.setSystemTime(base);

    expect(adapter.clock.offsetMs).toBe(0); // sin el descarte habría quedado en 20 000
    expect(fakeSdk.checkServerTime).toHaveBeenCalledTimes(1); // pedido directo: sin reintentos
    expect(warned('clock_sync_rejected')).toHaveLength(1);

    // Cierra en base + 10 s: con un reloj adelantado 20 s parecería cerrada.
    const openingNow = base - H + 10_001;
    fakeSdk.klineCandlestickData.mockResolvedValue(res([row(base - 3 * H), row(base - 2 * H), row(openingNow)]));
    const candles = await adapter.getKlines('SOLUSDT', '1h', { limit: 10 });
    expect(candles.map((c) => c.openTime)).toEqual([base - 3 * H, base - 2 * H]);
  });
});

describe('adaptador real: baneo 418', () => {
  it('con "banned until" a +10 min no sale ningún pedido antes de ese plazo, no se rinde y devuelve los datos de la siguiente respuesta', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const base = Date.UTC(2025, 11, 1, 12, 0, 30);
    vi.setSystemTime(base);
    fakeSdk.klineCandlestickData
      .mockRejectedValueOnce(new RateLimitBanError(`Way too many requests; IP banned until ${base + 600_000}.`))
      // El reloj nunca midió: el REST descarta la fila más nueva (base - 2 * H) aunque esté cerrada.
      .mockResolvedValue(res([row(base - 3 * H), row(base - 2 * H)]));
    const adapter = createBinanceAdapter(parseMarketConfig({ symbols: ['SOLUSDT'], intervals: ['1h'] }), logger);

    let result: Awaited<ReturnType<typeof adapter.getKlines>> | undefined;
    let failure: unknown;
    void adapter.getKlines('SOLUSDT', '1h', { limit: 10 }).then(
      (value) => (result = value),
      (error: unknown) => (failure = error),
    );
    await vi.advanceTimersByTimeAsync(599_999);
    expect(fakeSdk.klineCandlestickData).toHaveBeenCalledTimes(1);
    expect(result).toBeUndefined();
    expect(failure).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    expect(fakeSdk.klineCandlestickData).toHaveBeenCalledTimes(2);
    expect(failure).toBeUndefined();
    expect(result?.map((c) => c.openTime)).toEqual([base - 3 * H]);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ status: 418, waitMs: 600_000 }), 'rate_limited');
  });
});

describe('adaptador real + servidor websocket de loopback', () => {
  let server: FakeWsServer;
  let sub: KlineSubscription | null = null;
  let feed: MarketFeed | null = null;

  afterEach(async () => {
    await feed?.stop();
    await sub?.close();
    feed = null;
    sub = null;
    await server.close();
  });

  function feedSdk() {
    fakeSdk.checkServerTime.mockImplementation(() => Promise.resolve(res({ serverTime: Date.now() })));
    fakeSdk.exchangeInformation.mockResolvedValue(res(fixture('exchangeInfo.json')));
    fakeSdk.markPrice.mockResolvedValue(res(fixture('premiumIndex.json')));
  }

  it('un socket que abre y no manda datos termina en market_data_stalled, una sola vez, aunque siga reconectando', async () => {
    server = await startFakeWsServer(); // acepta y se calla
    feedSdk();
    const hourStart = Math.floor(Date.now() / H) * H;
    fakeSdk.klineCandlestickData.mockResolvedValue(res([row(hourStart - 3 * H), row(hourStart - 2 * H)]));
    const config = parseMarketConfig({
      wsBaseUrl: server.url,
      symbols: ['SOLUSDT'],
      intervals: ['1h'],
      reconnectBaseMs: 10,
      reconnectMaxMs: 20,
      staleAfterMs: 50,
      stalledWarnMs: 700,
    });
    const adapter = createBinanceAdapter(config, logger);
    feed = createMarketFeed({ adapter, config, logger, clock: adapter.clock });
    await feed.start();

    await vi.waitFor(() => expect(warned('ws_disconnected')).toHaveLength(1), { timeout: 3000 });
    expect(warned('market_data_stalled')).toHaveLength(0); // todavía no pasó stalledWarnMs
    await vi.waitFor(() => expect(warned('market_data_stalled')).toHaveLength(1), { timeout: 3000 });
    expect(server.connections()).toBeGreaterThanOrEqual(3); // siguió reconectando
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(warned('market_data_stalled')).toHaveLength(1);
    expect(warned('ws_disconnected')).toHaveLength(1); // un solo aviso por caída
  });

  it('mensajes inválidos no mantienen viva la conexión: sale ws_stale y nunca onOpen', async () => {
    server = await startFakeWsServer();
    const config = parseMarketConfig({
      wsBaseUrl: server.url,
      symbols: ['SOLUSDT'],
      intervals: ['1h'],
      reconnectBaseMs: 10,
      reconnectMaxMs: 20,
      staleAfterMs: 80,
    });
    const adapter = createBinanceAdapter(config, logger);
    const onOpen = vi.fn();
    sub = adapter.subscribeKlines([{ symbol: 'SOLUSDT', interval: '1h' }], { onCandle: vi.fn(), onOpen, onDown: vi.fn() });
    await vi.waitFor(() => expect(server.connections()).toBe(1));
    const spam = setInterval(() => server.broadcast('no es json'), 10);
    try {
      await vi.waitFor(() => expect(warned('ws_stale')).toHaveLength(1), { timeout: 3000 });
    } finally {
      clearInterval(spam);
    }
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('tras una reconexión el feed pide los klines en serie, par por par, con limit del tamaño del hueco', async () => {
    const hourStart = Math.floor(Date.now() / H) * H;
    const lastStored = hourStart - 5 * H;
    server = await startFakeWsServer({
      greeting: JSON.stringify({
        stream: 'solusdt@kline_1h',
        data: {
          e: 'kline',
          k: { t: hourStart, T: hourStart + H - 1, s: 'SOLUSDT', i: '1h', o: '1', c: '1', h: '1', l: '1', v: '1', n: 1, x: false, q: '1' },
        },
      }),
    });
    feedSdk();
    const calls: { symbol: string; limit: number; startTime: number | undefined }[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    fakeSdk.klineCandlestickData.mockImplementation(
      async (params: { symbol: string; limit: number; startTime?: number }) => {
        calls.push({ symbol: params.symbol, limit: params.limit, startTime: params.startTime });
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        const from = params.startTime ?? lastStored - 99 * H;
        const rows: unknown[] = [];
        for (let t = from; t <= (params.startTime === undefined ? lastStored : hourStart - H) && rows.length < params.limit; t += H) {
          rows.push(row(t));
        }
        return res(rows);
      },
    );
    const symbols = ['SOLUSDT', 'XRPUSDT', 'BNBUSDT'];
    const config = parseMarketConfig({
      wsBaseUrl: server.url,
      symbols,
      intervals: ['1h'],
      historyCandles: 100,
      reconnectBaseMs: 10,
      reconnectMaxMs: 20,
      staleAfterMs: 5000,
    });
    const adapter = createBinanceAdapter(config, logger);
    feed = createMarketFeed({ adapter, config, logger, clock: adapter.clock });
    await feed.start();
    await vi.waitFor(() => expect(server.connections()).toBe(1));
    calls.length = 0;
    maxInFlight = 0;

    server.dropClients();
    await vi.waitFor(() => expect(calls).toHaveLength(3), { timeout: 3000 });
    expect(calls.map((c) => c.symbol)).toEqual(symbols);
    expect(maxInFlight).toBe(1);
    for (const call of calls) {
      expect(call.startTime).toBe(lastStored + H);
      expect(call.limit).toBeGreaterThanOrEqual(6); // 5 horas de hueco + 1
      expect(call.limit).toBeLessThanOrEqual(8);
    }
    await vi.waitFor(() =>
      expect(feed?.candles({ symbol: 'BNBUSDT', interval: '1h' }).at(-1)?.openTime).toBe(hourStart - H),
    );
    expect(feed.candles({ symbol: 'SOLUSDT', interval: '1h' }).at(-1)?.openTime).toBe(hourStart - H);
  });
});

describe('adaptador real: reloj ante fallas del primer /time (arranque del feed)', () => {
  let server: FakeWsServer;
  let feed: MarketFeed | null = null;

  beforeEach(async () => {
    server = await startFakeWsServer();
    fakeSdk.exchangeInformation.mockResolvedValue(res(fixture('exchangeInfo.json')));
    fakeSdk.markPrice.mockResolvedValue(res(fixture('premiumIndex.json')));
  });

  afterEach(async () => {
    await feed?.stop();
    feed = null;
    await server.close();
  });

  function klinesBefore(now: number): void {
    const hourStart = Math.floor(now / H) * H;
    fakeSdk.klineCandlestickData.mockResolvedValue(res([row(hourStart - 3 * H), row(hourStart - 2 * H)]));
  }

  function makeFeed(extra: Record<string, unknown> = {}) {
    const config = parseMarketConfig({
      wsBaseUrl: server.url,
      symbols: ['SOLUSDT'],
      intervals: ['1h'],
      staleAfterMs: 3_600_000,
      ...extra,
    });
    const adapter = createBinanceAdapter(config, logger);
    feed = createMarketFeed({ adapter, config, logger, clock: adapter.clock });
    return { adapter, feed };
  }

  it('primer /time con 418 "banned until +10 min": start() no rechaza, no sale ningún pedido antes del plazo y el arranque termina bien', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const base = Date.UTC(2025, 11, 1, 12, 0, 30);
    vi.setSystemTime(base);
    klinesBefore(base);
    fakeSdk.checkServerTime
      .mockRejectedValueOnce(new RateLimitBanError(`Way too many requests; IP banned until ${base + 600_000}.`))
      .mockImplementation(() => Promise.resolve(res({ serverTime: Date.now() })));
    const { feed: f } = makeFeed();

    let outcome: 'pending' | 'ok' | 'rejected' = 'pending';
    void f.start().then(
      () => (outcome = 'ok'),
      () => (outcome = 'rejected'),
    );
    await vi.advanceTimersByTimeAsync(599_999);
    expect(fakeSdk.checkServerTime).toHaveBeenCalledTimes(1); // ningún /time antes del plazo
    expect(fakeSdk.exchangeInformation).not.toHaveBeenCalled();
    expect(fakeSdk.klineCandlestickData).not.toHaveBeenCalled();
    expect(outcome).toBe('pending');

    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(outcome).not.toBe('pending'));
    expect(outcome).toBe('ok');
    expect(fakeSdk.checkServerTime).toHaveBeenCalledTimes(2);
    expect(warned('clock_sync_failed')).toHaveLength(0);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ status: 418, waitMs: 600_000 }), 'rate_limited');
    expect(logger.error).not.toHaveBeenCalledWith(expect.anything(), 'market_start_failed');
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ clockOffsetMs: 0 }), 'market_ready');
  });

  it('primer /time con NetworkError: se reintenta y el arranque termina bien con la hora del segundo', async () => {
    klinesBefore(Date.now());
    fakeSdk.checkServerTime
      .mockRejectedValueOnce(new NetworkError('socket hang up'))
      .mockImplementation(() => Promise.resolve(res({ serverTime: Date.now() + 250 })));
    const { feed: f } = makeFeed({ reconnectBaseMs: 5, reconnectMaxMs: 10 });

    await f.start();

    expect(fakeSdk.checkServerTime).toHaveBeenCalledTimes(2);
    expect(warned('clock_sync_failed')).toHaveLength(0);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ clockOffsetMs: expect.closeTo(250, -1) as number }),
      'market_ready',
    );
  });

  it('si todos los /time fallan, el arranque sigue con offset 0 y deja un solo clock_sync_failed', async () => {
    klinesBefore(Date.now());
    fakeSdk.checkServerTime.mockRejectedValue(new NetworkError('ECONNRESET'));
    const { adapter, feed: f } = makeFeed({ reconnectBaseMs: 5, reconnectMaxMs: 10, restMaxRetries: 2 });

    await expect(f.start()).resolves.toBeUndefined();

    expect(fakeSdk.checkServerTime).toHaveBeenCalledTimes(3); // restMaxRetries + 1 intentos, sin multiplicarse
    expect(adapter.clock.offsetMs).toBe(0);
    expect(warned('clock_sync_failed')).toHaveLength(1);
    expect(warned('clock_sync_failed')[0]?.[0]).toEqual(expect.objectContaining({ attempts: 3, offsetMs: 0, error: 'ECONNRESET' }));
    expect(logger.error).not.toHaveBeenCalledWith(expect.anything(), 'market_start_failed');
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ clockOffsetMs: 0 }), 'market_ready');
  });
});

describe('adaptador real: ban vigente y reloj', () => {
  it('con un ban vigente en la puerta, la reconexión del websocket no manda /time antes del plazo', async () => {
    const server = await startFakeWsServer({
      greeting: JSON.stringify({ stream: 'solusdt@kline_1h', data: { e: 'kline', k: { t: 0, T: 1, s: 'SOLUSDT', i: '1h', o: '1', c: '1', h: '1', l: '1', v: '1', n: 1, x: false, q: '1' } } }),
    });
    const timeCalls: number[] = [];
    fakeSdk.checkServerTime.mockImplementation(() => {
      timeCalls.push(Date.now());
      return Promise.resolve(res({ serverTime: Date.now() }));
    });
    fakeSdk.exchangeInformation.mockResolvedValue(res(fixture('exchangeInfo.json')));
    fakeSdk.markPrice.mockResolvedValue(res(fixture('premiumIndex.json')));
    const hourStart = Math.floor(Date.now() / H) * H;
    let banUntil = 0;
    fakeSdk.klineCandlestickData.mockImplementation(() => {
      if (banUntil > 0 && !banned) {
        banned = true;
        return Promise.reject(new RateLimitBanError(`IP banned until ${banUntil}.`));
      }
      return Promise.resolve(res([row(hourStart - 3 * H), row(hourStart - 2 * H)]));
    });
    let banned = false;
    const config = parseMarketConfig({ wsBaseUrl: server.url, symbols: ['SOLUSDT'], intervals: ['1h'], reconnectBaseMs: 10, reconnectMaxMs: 20, staleAfterMs: 60_000 });
    const adapter = createBinanceAdapter(config, logger);
    const feed = createMarketFeed({ adapter, config, logger, clock: adapter.clock });
    try {
      await feed.start();
      await vi.waitFor(() => expect(server.connections()).toBe(1));
      expect(timeCalls).toHaveLength(1); // el del arranque

      banUntil = Date.now() + 900;
      const direct = adapter.getKlines('SOLUSDT', '1h', { limit: 10 }); // recibe el 418 y espera el plazo
      await vi.waitFor(() => expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ status: 418 }), 'rate_limited'));
      server.dropClients(); // la reconexión dispara clock.sync()

      await vi.waitFor(() => expect(server.connections()).toBeGreaterThanOrEqual(2), { timeout: 3000 });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(timeCalls).toHaveLength(1); // sigue esperando el ban: ningún /time nuevo

      await direct;
      await vi.waitFor(() => expect(timeCalls).toHaveLength(2), { timeout: 3000 });
      expect(timeCalls[1]).toBeGreaterThanOrEqual(banUntil - 5);
    } finally {
      await feed.stop();
      await server.close();
    }
  });

  it('un 418 con "banned until" ya pasado (reloj del bot 15 min adelantado) espera rateLimitFallbackMs en vez de reintentar enseguida', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const base = Date.UTC(2025, 11, 1, 12, 0, 30);
    vi.setSystemTime(base);
    const past = base - 15 * 60_000;
    fakeSdk.klineCandlestickData
      .mockRejectedValueOnce(new RateLimitBanError(`IP banned until ${past}.`))
      .mockResolvedValue(res([row(base - 3 * H)]));
    const adapter = createBinanceAdapter(parseMarketConfig({ symbols: ['SOLUSDT'], intervals: ['1h'], rateLimitFallbackMs: 30_000 }), logger);

    let result: unknown;
    void adapter.getKlines('SOLUSDT', '1h', { limit: 10 }).then((value) => (result = value));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fakeSdk.klineCandlestickData).toHaveBeenCalledTimes(1);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(fakeSdk.klineCandlestickData).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ status: 418, waitMs: 30_000 }), 'rate_limited');
  });

  it('un 418 con plazo pasado en el /time del reloj tampoco reintenta sin espera', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const base = Date.UTC(2025, 11, 1, 12, 0, 30);
    vi.setSystemTime(base);
    fakeSdk.checkServerTime
      .mockRejectedValueOnce(new RateLimitBanError(`IP banned until ${base - 15 * 60_000}.`))
      .mockImplementation(() => Promise.resolve(res({ serverTime: Date.now() })));
    const adapter = createBinanceAdapter(parseMarketConfig({ symbols: ['SOLUSDT'], intervals: ['1h'], rateLimitFallbackMs: 30_000 }), logger);

    let done = false;
    void adapter.clock.sync().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fakeSdk.checkServerTime).toHaveBeenCalledTimes(1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(fakeSdk.checkServerTime).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(done).toBe(true));
  });
});

describe('adaptador real: regla 4 (solo velas cerradas) con el RTT máximo aceptado', () => {
  it('con RTT de 1999 ms y el servidor respondiendo al final, no entra una vela a la que le faltan 501 ms para cerrar', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const base = Date.UTC(2025, 11, 1, 12, 0, 0);
    vi.setSystemTime(base);
    fakeSdk.checkServerTime.mockImplementation(() => {
      vi.setSystemTime(base + 1999); // el pedido tarda 1999 ms (justo bajo el descarte de 2000)
      return Promise.resolve(res({ serverTime: base + 1999 }));
    });
    const adapter = createBinanceAdapter(parseMarketConfig({ symbols: ['SOLUSDT'], intervals: ['1h'], restMaxRetries: 0 }), logger);
    await adapter.clock.sync();
    vi.setSystemTime(base);
    expect(adapter.clock.offsetMs).toBe(999.5); // la medición se aceptó y el reloj quedó ~1 s adelantado
    expect(warned('clock_sync_rejected')).toHaveLength(0);

    const openingNow = base - H + 501; // le faltan 501 ms para cerrar (la hora real es `base`)
    const justClosed = base - 2 * H; // ya cerró hace una hora
    fakeSdk.klineCandlestickData.mockResolvedValue(res([row(base - 3 * H), row(justClosed), row(openingNow)]));
    const candles = await adapter.getKlines('SOLUSDT', '1h', { limit: 10 });

    expect(candles.map((c) => c.openTime)).toEqual([base - 3 * H, justClosed]);
  });
});
