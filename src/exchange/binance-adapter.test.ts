// Prueba el adaptador real de Binance: websocket contra un servidor ws en loopback y SDK de REST reemplazado por uno falso (sin red).
// Comprueba que en una reconexión el reloj se resincroniza antes de avisar onOpen, y que un fallo de sincronización no la bloquea.
import { BadRequestError, NetworkError, RateLimitBanError } from '@binance/derivatives-trading-usds-futures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseMarketConfig } from '../config/market.js';
import { startFakeWsServer, type FakeWsServer } from '../../tests/helpers/fake-ws-server.js';
import { createBinanceAdapter } from './binance-adapter.js';
import type { KlineSubscription } from './types.js';

const fakeSdk = vi.hoisted(() => ({ checkServerTime: vi.fn(), getFundingRateHistory: vi.fn() }));

vi.mock('./rest.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./rest.js')>();
  return { ...original, createBinanceReadClient: () => fakeSdk };
});

function serverTimeResponse(serverTime: number) {
  return { data: () => Promise.resolve({ serverTime }), status: 200, headers: {}, rateLimits: [] };
}

// Vela en curso válida: con el primer mensaje válido el cliente da por abierta la conexión (onOpen).
const GREETING = JSON.stringify({
  stream: 'solusdt@kline_1h',
  data: {
    e: 'kline',
    k: { t: 0, T: 3_599_999, s: 'SOLUSDT', i: '1h', o: '1', c: '1', h: '1', l: '1', v: '1', n: 1, x: false, q: '1' },
  },
});

describe('createBinanceAdapter: reconexión del websocket', () => {
  let server: FakeWsServer;
  let sub: KlineSubscription | null = null;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const opens: { reconnect: boolean }[] = [];

  function subscribe() {
    const config = parseMarketConfig({
      wsBaseUrl: server.url,
      symbols: ['SOLUSDT'],
      intervals: ['1h'],
      reconnectBaseMs: 10,
      reconnectMaxMs: 20,
      staleAfterMs: 5000,
    });
    const adapter = createBinanceAdapter(config, logger);
    sub = adapter.subscribeKlines([{ symbol: 'SOLUSDT', interval: '1h' }], {
      onCandle: () => undefined,
      onOpen: (info) => opens.push(info),
      onDown: () => undefined,
    });
    return adapter;
  }

  beforeEach(async () => {
    server = await startFakeWsServer({ greeting: GREETING });
    opens.length = 0;
    vi.clearAllMocks();
    fakeSdk.checkServerTime.mockReset();
    fakeSdk.getFundingRateHistory.mockReset();
  });

  afterEach(async () => {
    await sub?.close();
    sub = null;
    await server.close();
  });

  it('la primera apertura avisa onOpen({reconnect:false}) sin sincronizar el reloj', async () => {
    subscribe();
    await vi.waitFor(() => expect(opens).toEqual([{ reconnect: false }]));
    expect(fakeSdk.checkServerTime).not.toHaveBeenCalled();
  });

  it('en una reconexión espera la sincronización del reloj antes de avisar onOpen({reconnect:true})', async () => {
    let release: (value: unknown) => void = () => undefined;
    fakeSdk.checkServerTime.mockReturnValue(new Promise((resolve) => (release = resolve)));
    subscribe();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    server.dropClients();
    await vi.waitFor(() => expect(server.connections()).toBe(2));
    await vi.waitFor(() => expect(fakeSdk.checkServerTime).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 60)); // la sincronización sigue pendiente
    expect(opens).toEqual([{ reconnect: false }]);
    release(serverTimeResponse(Date.now()));
    await vi.waitFor(() => expect(opens).toEqual([{ reconnect: false }, { reconnect: true }]));
  });

  it('la sincronización de la reconexión corrige el reloj del adaptador', async () => {
    fakeSdk.checkServerTime.mockResolvedValue(serverTimeResponse(Date.now() + 5000));
    const adapter = subscribe();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    expect(adapter.clock.offsetMs).toBe(0);
    server.dropClients();
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    expect(adapter.clock.offsetMs).toBeGreaterThan(4500);
    expect(adapter.clock.offsetMs).toBeLessThan(5500);
  });

  it('si la sincronización falla registra clock_sync_failed y avisa onOpen igual, una sola vez', async () => {
    fakeSdk.checkServerTime.mockRejectedValue(new BadRequestError('hora rechazada'));
    subscribe();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    server.dropClients();
    await vi.waitFor(() => expect(opens).toEqual([{ reconnect: false }, { reconnect: true }]));
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.stringContaining('hora rechazada') as unknown }),
      'clock_sync_failed',
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(opens).toHaveLength(2);
    expect(fakeSdk.checkServerTime).toHaveBeenCalledTimes(4); // un intento por reconexión: restMaxRetries + 1
  });

  it('cada reconexión sincroniza de nuevo el reloj', async () => {
    fakeSdk.checkServerTime.mockResolvedValue(serverTimeResponse(Date.now()));
    subscribe();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    server.dropClients();
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    server.dropClients();
    await vi.waitFor(() => expect(opens).toHaveLength(3));
    expect(fakeSdk.checkServerTime).toHaveBeenCalledTimes(2);
    expect(opens.map((o) => o.reconnect)).toEqual([false, true, true]);
  });

  it('un 418 en el primer /time espera el plazo del ban antes de volver a medir y no falla', async () => {
    const calls: number[] = [];
    fakeSdk.checkServerTime.mockImplementation(() => {
      calls.push(Date.now());
      if (calls.length === 1) {
        return Promise.reject(new RateLimitBanError(`Way too many requests; IP banned until ${Date.now() + 300}.`));
      }
      return Promise.resolve(serverTimeResponse(Date.now() + 5000));
    });
    const adapter = subscribe();
    await expect(adapter.clock.sync()).resolves.toBeGreaterThan(4500);
    expect(calls).toHaveLength(2);
    expect((calls[1] ?? 0) - (calls[0] ?? 0)).toBeGreaterThanOrEqual(290);
  });

  it('un error de red en el primer /time se reintenta con la siguiente medición', async () => {
    fakeSdk.checkServerTime
      .mockRejectedValueOnce(new NetworkError('socket hang up'))
      .mockResolvedValue(serverTimeResponse(Date.now() + 5000));
    const adapter = subscribe();
    await expect(adapter.clock.sync()).resolves.toBeGreaterThan(4500);
    expect(fakeSdk.checkServerTime).toHaveBeenCalledTimes(2);
  });

  it('si ningún /time sirve, sync no falla: sigue con la diferencia que tiene y avisa clock_sync_failed', async () => {
    fakeSdk.checkServerTime.mockRejectedValue(new NetworkError('socket hang up'));
    const adapter = subscribe();
    await expect(adapter.clock.sync()).resolves.toBe(0);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: 'socket hang up' }), 'clock_sync_failed');
  });

  it('con un ban vigente (de otro pedido), la medición espera antes de salir', async () => {
    const calls: number[] = [];
    fakeSdk.checkServerTime.mockImplementation(() => {
      calls.push(Date.now());
      return calls.length === 1
        ? Promise.reject(new RateLimitBanError(`banned until ${Date.now() + 250}.`))
        : Promise.resolve(serverTimeResponse(Date.now()));
    });
    const adapter = subscribe();
    await adapter.clock.sync();
    await adapter.clock.sync(); // sin ban vigente: sale enseguida
    expect(calls).toHaveLength(3);
    expect((calls[2] ?? 0) - (calls[1] ?? 0)).toBeLessThan(100);
  });
});

describe('createBinanceAdapter: funding histórico', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
    fakeSdk.getFundingRateHistory.mockReset();
  });

  it('getFundingRateHistory pide al SDK con los parámetros dados y devuelve filas ya convertidas', async () => {
    fakeSdk.getFundingRateHistory.mockResolvedValue({
      data: () =>
        Promise.resolve([
          { symbol: 'SOLUSDT', fundingTime: 1_700_000_000_000, fundingRate: '-0.00005230', markPrice: '' },
          { symbol: 'SOLUSDT', fundingTime: 1_700_028_800_000, fundingRate: '0.0001', markPrice: '62.5' },
        ]),
      status: 200,
      headers: {},
      rateLimits: [],
    });
    const adapter = createBinanceAdapter(parseMarketConfig({ symbols: ['SOLUSDT'], intervals: ['1h'] }), logger);
    const rows = await adapter.getFundingRateHistory('SOLUSDT', { startTime: 1, endTime: 2, limit: 1000 });
    expect(fakeSdk.getFundingRateHistory).toHaveBeenCalledWith({ symbol: 'SOLUSDT', startTime: 1, endTime: 2, limit: 1000 });
    expect(rows).toEqual([
      { symbol: 'SOLUSDT', fundingTime: 1_700_000_000_000, fundingRate: -0.0000523, markPrice: null },
      { symbol: 'SOLUSDT', fundingTime: 1_700_028_800_000, fundingRate: 0.0001, markPrice: 62.5 },
    ]);
  });

  it('propaga una respuesta mal formada como error', async () => {
    fakeSdk.getFundingRateHistory.mockResolvedValue({ data: () => Promise.resolve({ no: 'lista' }), status: 200, headers: {}, rateLimits: [] });
    const adapter = createBinanceAdapter(parseMarketConfig({ symbols: ['SOLUSDT'], intervals: ['1h'] }), logger);
    await expect(adapter.getFundingRateHistory('SOLUSDT', { startTime: 1, endTime: 2, limit: 10 })).rejects.toThrow();
  });
});
