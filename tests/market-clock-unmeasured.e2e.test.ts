// Prueba de punta a punta (adaptador real con SDK simulado, feed y websocket en 127.0.0.1) la regla 4 con el reloj sin medir:
// si ningún /time se midió, getKlines descarta la fila más nueva y la vela abierta no entra al almacén aunque el reloj local
// vaya adelantado; el arranque sigue sano (la vela cerrada siguiente llega por websocket, contigua y sin repetirse);
// y con una medición válida la última vela cerrada entra normalmente. Sin red real ni base de datos.
import { NetworkError } from '@binance/derivatives-trading-usds-futures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseMarketConfig } from '../src/config/market.js';
import { createBinanceAdapter } from '../src/exchange/binance-adapter.js';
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
const exchangeInfo = {
  rateLimits: [{ rateLimitType: 'REQUEST_WEIGHT', interval: 'MINUTE', intervalNum: 1, limit: 2400 }],
  symbols: [
    {
      symbol: 'SOLUSDT',
      status: 'TRADING',
      contractType: 'PERPETUAL',
      quoteAsset: 'USDT',
      filters: [
        { filterType: 'PRICE_FILTER', tickSize: '0.0100' },
        { filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' },
        { filterType: 'MIN_NOTIONAL', notional: '5' },
      ],
    },
  ],
};
const premium = [
  { symbol: 'SOLUSDT', markPrice: '100.0', lastFundingRate: '0.0001', nextFundingTime: 1, time: 1 },
];

function res(data: unknown) {
  return { data: () => Promise.resolve(data as never), status: 200, headers: {}, rateLimits: [] };
}

/** Fila de klines de Binance (1h) que abre en `openTime`. */
function row(openTime: number): unknown[] {
  return [openTime, '1.0', '2.0', '0.5', '1.5', '10', openTime + H - 1, '15', 7, '0', '0', '0'];
}

function wsClosed(openTime: number): string {
  return JSON.stringify({
    stream: 'solusdt@kline_1h',
    data: {
      e: 'kline',
      k: { t: openTime, T: openTime + H - 1, s: 'SOLUSDT', i: '1h', o: '1', c: '1.5', h: '2', l: '0.5', v: '10', n: 7, x: true, q: '15' },
    },
  });
}

function warned(message: string): unknown[][] {
  return logger.warn.mock.calls.filter(([, m]) => m === message);
}

let server: FakeWsServer;
let feed: MarketFeed | null = null;

beforeEach(async () => {
  vi.clearAllMocks();
  for (const fn of Object.values(fakeSdk)) fn.mockReset();
  fakeSdk.exchangeInformation.mockResolvedValue(res(exchangeInfo));
  fakeSdk.markPrice.mockResolvedValue(res(premium));
  server = await startFakeWsServer();
});

afterEach(async () => {
  await feed?.stop();
  feed = null;
  await server.close();
  vi.useRealTimers();
});

function makeAdapterAndFeed() {
  const config = parseMarketConfig({
    wsBaseUrl: server.url,
    symbols: ['SOLUSDT'],
    intervals: ['1h'],
    restMaxRetries: 0,
    staleAfterMs: 3_600_000,
  });
  const adapter = createBinanceAdapter(config, logger);
  feed = createMarketFeed({ adapter, config, logger, clock: adapter.clock });
  return { adapter, feed };
}

describe('reloj sin medir: la vela abierta no entra (regla 4)', () => {
  // Hora real: faltan 500 ms para que cierre la vela que abrió en `open`. El reloj local va 2000 ms adelantado.
  const open = Date.UTC(2025, 11, 1, 12, 0, 0);
  const realNow = open + H - 500;
  const localNow = realNow + 2000;

  it('con /time siempre fallando (socket hang up) y el reloj local adelantado, getKlines no devuelve la vela abierta', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(localNow);
    fakeSdk.checkServerTime.mockRejectedValue(new NetworkError('socket hang up'));
    fakeSdk.klineCandlestickData.mockResolvedValue(res([row(open - H), row(open)]));
    const { adapter } = makeAdapterAndFeed();

    await adapter.clock.sync();
    expect(adapter.clock.measured).toBe(false);
    expect(adapter.clock.now()).toBe(localNow); // sin corregir: la hora de la prueba

    const candles = await adapter.getKlines('BTCUSDT', '1h', { limit: 2 });

    expect(candles.map((c) => c.openTime)).toEqual([open - H]);
    expect(candles.some((c) => c.openTime === open)).toBe(false);
  });

  it('con feed.start() y /time siempre fallando, el almacén no tiene la vela abierta y el arranque sigue sano', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(localNow);
    fakeSdk.checkServerTime.mockRejectedValue(new NetworkError('socket hang up'));
    fakeSdk.klineCandlestickData.mockResolvedValue(res([row(open - H), row(open)]));
    const { feed: f } = makeAdapterAndFeed();

    await expect(f.start()).resolves.toBeUndefined();

    expect(f.candles({ symbol: 'SOLUSDT', interval: '1h' }).map((c) => c.openTime)).toEqual([open - H]);
    expect(warned('clock_sync_failed')).toHaveLength(1);
    expect(logger.error).not.toHaveBeenCalledWith(expect.anything(), 'market_start_failed');
  });
});

describe('reloj sin medir: arranque sano', () => {
  it('carga la serie con una vela menos y la vela cerrada siguiente llega por websocket contigua, sin hueco ni repetida', async () => {
    const hourStart = Math.floor(Date.now() / H) * H;
    fakeSdk.checkServerTime.mockRejectedValue(new NetworkError('ECONNRESET'));
    // Todas cerradas: sin medir se descarta igual la más nueva (hourStart - H).
    fakeSdk.klineCandlestickData.mockResolvedValue(res([row(hourStart - 3 * H), row(hourStart - 2 * H), row(hourStart - H)]));
    const { adapter, feed: f } = makeAdapterAndFeed();
    const received: { openTime: number; source: string }[] = [];
    f.onCandleClosed((c, source) => received.push({ openTime: c.openTime, source }));

    await f.start();
    expect(adapter.clock.measured).toBe(false);
    const key = { symbol: 'SOLUSDT', interval: '1h' } as const;
    expect(f.candles(key).map((c) => c.openTime)).toEqual([hourStart - 3 * H, hourStart - 2 * H]);

    await vi.waitFor(() => expect(server.connections()).toBe(1));
    server.broadcast(wsClosed(hourStart - H));
    await vi.waitFor(() => expect(f.candles(key)).toHaveLength(3));
    server.broadcast(wsClosed(hourStart - H)); // repetida por el websocket: no se duplica

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(f.candles(key).map((c) => c.openTime)).toEqual([hourStart - 3 * H, hourStart - 2 * H, hourStart - H]);
    expect(received).toEqual([{ openTime: hourStart - H, source: 'ws' }]); // una sola vez
    expect(warned('gap_detected')).toHaveLength(0);
    expect(warned('gap_fill_failed')).toHaveLength(0);
    expect(fakeSdk.klineCandlestickData).toHaveBeenCalledTimes(1); // sin relleno extra
  });
});

describe('reloj medido: la última vela cerrada entra normalmente', () => {
  it('con una medición válida, getKlines devuelve la última vela cerrada y descarta solo la abierta', async () => {
    const hourStart = Math.floor(Date.now() / H) * H;
    fakeSdk.checkServerTime.mockImplementation(() => Promise.resolve(res({ serverTime: Date.now() })));
    fakeSdk.klineCandlestickData.mockResolvedValue(res([row(hourStart - 2 * H), row(hourStart - H), row(hourStart)]));
    const { adapter } = makeAdapterAndFeed();

    await adapter.clock.sync();
    expect(adapter.clock.measured).toBe(true);

    const candles = await adapter.getKlines('SOLUSDT', '1h', { limit: 3 });
    expect(candles.map((c) => c.openTime)).toEqual([hourStart - 2 * H, hourStart - H]);
  });

  it('feed.start() con /time válido deja la última vela cerrada en el almacén, y una medición fallida después no vuelve a descartarla', async () => {
    const hourStart = Math.floor(Date.now() / H) * H;
    fakeSdk.checkServerTime.mockImplementationOnce(() => Promise.resolve(res({ serverTime: Date.now() })));
    fakeSdk.checkServerTime.mockRejectedValue(new NetworkError('socket hang up'));
    fakeSdk.klineCandlestickData.mockResolvedValue(res([row(hourStart - 2 * H), row(hourStart - H), row(hourStart)]));
    const { adapter, feed: f } = makeAdapterAndFeed();

    await f.start();
    expect(f.candles({ symbol: 'SOLUSDT', interval: '1h' }).map((c) => c.openTime)).toEqual([hourStart - 2 * H, hourStart - H]);

    await adapter.clock.sync(); // falla: conserva la medición anterior
    expect(adapter.clock.measured).toBe(true);
    const again = await adapter.getKlines('SOLUSDT', '1h', { limit: 3 });
    expect(again.map((c) => c.openTime)).toEqual([hourStart - 2 * H, hourStart - H]);
  });

  it('un /time que falla primero y luego responde bien: antes descarta la más nueva, después ya no', async () => {
    const hourStart = Math.floor(Date.now() / H) * H;
    fakeSdk.checkServerTime
      .mockRejectedValueOnce(new NetworkError('socket hang up'))
      .mockImplementation(() => Promise.resolve(res({ serverTime: Date.now() })));
    fakeSdk.klineCandlestickData.mockResolvedValue(res([row(hourStart - 2 * H), row(hourStart - H)]));
    const { adapter } = makeAdapterAndFeed();

    await adapter.clock.sync(); // restMaxRetries 0: un solo intento, falla
    expect(adapter.clock.measured).toBe(false);
    expect((await adapter.getKlines('SOLUSDT', '1h', { limit: 2 })).map((c) => c.openTime)).toEqual([hourStart - 2 * H]);
    await adapter.clock.sync(); // este responde bien
    expect(adapter.clock.measured).toBe(true);
    expect((await adapter.getKlines('SOLUSDT', '1h', { limit: 2 })).map((c) => c.openTime)).toEqual([hourStart - 2 * H, hourStart - H]);
  });
});
