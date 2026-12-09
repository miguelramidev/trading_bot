// Prueba el websocket de velas contra un servidor ws real en loopback (sin internet) y la espera de reconexión como función pura.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeWsServer, type FakeWsServer } from '../../tests/helpers/fake-ws-server.js';
import { createKlineStream, reconnectDelay } from './kline-stream.js';
import type { Candle, KlineSubscription } from './types.js';

describe('reconnectDelay', () => {
  const config = { reconnectBaseMs: 1000, reconnectMaxMs: 60_000 };

  it('crece al doble, con tope y variación del 50 % al 100 %', () => {
    expect(reconnectDelay(0, config, () => 1)).toBe(1000);
    expect(reconnectDelay(3, config, () => 1)).toBe(8000);
    expect(reconnectDelay(10, config, () => 1)).toBe(60_000);
    expect(reconnectDelay(3, config, () => 0)).toBe(4000);
  });
});

function kline(symbol: string, interval: string, openTime: number, closed: boolean) {
  return JSON.stringify({
    stream: `${symbol.toLowerCase()}@kline_${interval}`,
    data: {
      e: 'kline',
      E: openTime + 1,
      s: symbol,
      k: {
        t: openTime, T: openTime + 3_599_999, s: symbol, i: interval, f: 1, L: 2,
        o: '100.0', c: '101.5', h: '102.0', l: '99.5', v: '10.0', n: 42, x: closed, q: '1000.0', V: '5.0', Q: '500.0', B: '0',
      },
    },
  });
}

// Vela en curso válida: el primer mensaje válido es lo que da por abierta la conexión (onOpen).
const OPEN_KLINE = kline('SOLUSDT', '1h', 0, false);

describe('createKlineStream', () => {
  let server: FakeWsServer;
  let sub: KlineSubscription | null = null;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const candles: Candle[] = [];
  const opens: { reconnect: boolean }[] = [];
  const downs: string[] = [];
  const config = { reconnectBaseMs: 10, reconnectMaxMs: 40, staleAfterMs: 80, wsBaseUrl: '' };

  function start() {
    sub = createKlineStream({
      series: [{ symbol: 'SOLUSDT', interval: '1h' }, { symbol: 'XRPUSDT', interval: '4h' }],
      handlers: { onCandle: (c) => candles.push(c), onOpen: (i) => opens.push(i), onDown: (r) => downs.push(r) },
      config: { ...config, wsBaseUrl: server.url },
      logger,
      now: Date.now,
    });
    return sub;
  }

  beforeEach(async () => {
    server = await startFakeWsServer({ greeting: OPEN_KLINE });
    candles.length = 0;
    opens.length = 0;
    downs.length = 0;
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await sub?.close();
    sub = null;
    await server.close();
  });

  it('pide la URL combinada y solo entrega las velas cerradas', async () => {
    start();
    await vi.waitFor(() => expect(opens).toEqual([{ reconnect: false }]));
    expect(server.requestedUrls()).toEqual(['/market/stream?streams=solusdt@kline_1h/xrpusdt@kline_4h']);
    server.broadcast(kline('SOLUSDT', '1h', 1000, false));
    server.broadcast(kline('SOLUSDT', '1h', 1000, true));
    await vi.waitFor(() => expect(candles).toHaveLength(1));
    expect(candles[0]).toEqual({
      symbol: 'SOLUSDT', interval: '1h', openTime: 1000, closeTime: 3_600_999,
      open: 100, high: 102, low: 99.5, close: 101.5, volume: 10, quoteVolume: 1000, trades: 42,
    });
    expect(sub?.status().state).toBe('open');
  });

  it('ignora un mensaje inválido o de otro stream y avisa una sola vez por minuto', async () => {
    start();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    server.broadcast('no es json');
    server.broadcast(kline('DOGEUSDT', '1h', 1000, true));
    server.broadcast(JSON.stringify({ stream: 'solusdt@kline_1h', data: { e: 'kline' } }));
    server.broadcast(kline('SOLUSDT', '1h', 2000, true));
    await vi.waitFor(() => expect(candles.map((c) => c.openTime)).toEqual([2000]));
    expect(logger.warn.mock.calls.filter(([, m]) => m === 'ws_message_invalid')).toHaveLength(1);
  });

  it('reconecta cuando el servidor corta y marca onOpen con reconnect', async () => {
    start();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    server.dropClients();
    await vi.waitFor(() => expect(opens).toEqual([{ reconnect: false }, { reconnect: true }]));
    expect(downs).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ code: 1001 }), 'ws_disconnected');
    server.broadcast(kline('SOLUSDT', '1h', 3000, true));
    await vi.waitFor(() => expect(candles).toHaveLength(1));
    expect(sub?.status().downSince).toBeNull();
  });

  it('detecta una conexión muerta (acepta y no manda nada) y reconecta', async () => {
    start();
    await vi.waitFor(() => expect(opens.length).toBeGreaterThanOrEqual(2));
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ staleAfterMs: 80 }), 'ws_stale');
    expect(server.connections()).toBeGreaterThanOrEqual(2);
  });

  it('close() no deja reconexiones ni nuevas conexiones', async () => {
    start();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    server.dropClients();
    await sub?.close();
    const before = server.connections();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(server.connections()).toBe(before);
  });
});

describe('createKlineStream: reconexión, ignorados y cierre', () => {
  let server: FakeWsServer;
  let sub: KlineSubscription | null = null;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const candles: Candle[] = [];
  const opens: { reconnect: boolean }[] = [];
  const downs: string[] = [];
  const baseConfig = { reconnectBaseMs: 20, reconnectMaxMs: 80, staleAfterMs: 5000, wsBaseUrl: '' };
  const series = [{ symbol: 'SOLUSDT', interval: '1h' as const }, { symbol: 'XRPUSDT', interval: '4h' as const }];
  let clock = 1_000_000;

  function start(opts: { url?: string; stale?: number; series?: typeof series } = {}) {
    sub = createKlineStream({
      series: opts.series ?? series,
      handlers: { onCandle: (c) => candles.push(c), onOpen: (i) => opens.push(i), onDown: (r) => downs.push(r) },
      config: { ...baseConfig, staleAfterMs: opts.stale ?? baseConfig.staleAfterMs, wsBaseUrl: opts.url ?? server.url },
      logger,
      now: () => clock,
      random: () => 1, // sin variación: la espera es exactamente min(max, base * 2^n)
    });
    return sub;
  }

  /** Esperas ("nextDelayMs") de cada caída (`ws_disconnected`) o intento fallido (`ws_reconnect_failed`), en orden. */
  function delays(): number[] {
    const entries = [logger.warn, logger.info].flatMap((fn) =>
      fn.mock.calls.map((call, i) => ({ call, order: fn.mock.invocationCallOrder[i] ?? 0 })),
    );
    return entries
      .filter(({ call }) => call[1] === 'ws_disconnected' || call[1] === 'ws_reconnect_failed')
      .sort((a, b) => a.order - b.order)
      .map(({ call }) => (call[0] as { nextDelayMs: number }).nextDelayMs);
  }

  beforeEach(async () => {
    server = await startFakeWsServer({ greeting: OPEN_KLINE });
    candles.length = 0;
    opens.length = 0;
    downs.length = 0;
    clock = 1_000_000;
    vi.clearAllMocks();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await sub?.close();
    sub = null;
    await server.close();
  });

  it('con el servidor caído reintenta con espera creciente y con tope', async () => {
    const dead = await startFakeWsServer();
    const deadUrl = dead.url;
    await dead.close();
    start({ url: deadUrl });
    await vi.waitFor(() => expect(delays().length).toBeGreaterThanOrEqual(5), { timeout: 3000 });
    expect(delays().slice(0, 5)).toEqual([20, 40, 80, 80, 80]);
    expect(opens).toEqual([]);
    expect(sub?.status().state).not.toBe('open');
    expect(sub?.status().downSince).toBe(1_000_000);
    expect(downs).toHaveLength(1); // los intentos fallidos no repiten onDown
    expect(logger.warn.mock.calls.filter(([, m]) => m === 'ws_disconnected')).toHaveLength(1);
  });

  it('los intentos vuelven a 0 con el primer mensaje válido y no con el open', async () => {
    await server.close();
    server = await startFakeWsServer(); // sin saludo: abre pero no manda nada
    start();
    await vi.waitFor(() => expect(server.connections()).toBe(1));
    server.dropClients(); // abrió sin mensajes: espera 20 (intento 0)
    await vi.waitFor(() => expect(server.connections()).toBe(2));
    server.dropClients(); // abrió pero no llegó ningún mensaje: no se reinició, espera 40
    await vi.waitFor(() => expect(server.connections()).toBe(3));
    server.broadcast(kline('SOLUSDT', '1h', 1000, true));
    await vi.waitFor(() => expect(candles).toHaveLength(1));
    expect(opens).toEqual([{ reconnect: true }]); // onOpen llega con el primer mensaje, no con el open
    server.dropClients(); // con el mensaje se reinició: vuelve a 20
    await vi.waitFor(() => expect(server.connections()).toBe(4));
    expect(delays()).toEqual([20, 40, 20]);
  });

  it('un socket que abre y no manda nada no llama a onOpen ni repite onDown', async () => {
    await server.close();
    server = await startFakeWsServer();
    start({ stale: 40 });
    await vi.waitFor(() => expect(server.connections()).toBeGreaterThanOrEqual(3), { timeout: 3000 });
    expect(opens).toEqual([]);
    expect(downs).toHaveLength(1);
  });

  it('los mensajes inválidos o de otro stream no mantienen viva la conexión', async () => {
    await server.close();
    server = await startFakeWsServer();
    start({ stale: 60 });
    await vi.waitFor(() => expect(server.connections()).toBe(1));
    const spam = setInterval(() => server.broadcast('no es json'), 10);
    try {
      await vi.waitFor(() => expect(logger.warn.mock.calls.some(([, m]) => m === 'ws_stale')).toBe(true), { timeout: 3000 });
    } finally {
      clearInterval(spam);
    }
    expect(opens).toEqual([]);
  });

  it('una caída produce una sola reconexión y un solo onDown', async () => {
    start();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    server.dropClients();
    await vi.waitFor(() => expect(opens).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(server.connections()).toBe(2);
    expect(downs).toHaveLength(1);
    expect(delays()).toHaveLength(1);
  });

  it('una caída por conexión muerta (ws_stale) también reconecta una sola vez', async () => {
    start({ stale: 60 });
    await vi.waitFor(() => expect(opens).toHaveLength(2), { timeout: 3000 });
    expect(logger.warn.mock.calls.filter(([, m]) => m === 'ws_stale').length).toBeGreaterThanOrEqual(1);
    // cada ws_stale produce exactamente un ws_disconnected y un onDown
    await vi.waitFor(() => expect(downs.length).toBe(delays().length));
    expect(logger.warn.mock.calls.filter(([, m]) => m === 'ws_stale')).toHaveLength(downs.length);
  });

  it('la conexión no se da por muerta mientras lleguen mensajes (incluso velas en curso)', async () => {
    start({ stale: 150 });
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    for (let i = 0; i < 8; i++) {
      server.broadcast(kline('SOLUSDT', '1h', 1000 + i, false));
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    expect(logger.warn.mock.calls.filter(([, m]) => m === 'ws_stale')).toHaveLength(0);
    expect(server.connections()).toBe(1);
    expect(candles).toEqual([]);
  });

  it('ignora un mensaje de un stream que no pidió o cuyo s o i no coinciden con el stream', async () => {
    start();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    server.broadcast(kline('SOLUSDT', '4h', 1000, true)); // solusdt@kline_4h: no se pidió
    const wrongSymbol = JSON.parse(kline('SOLUSDT', '1h', 1000, true)) as { data: { k: { s: string } } };
    wrongSymbol.data.k.s = 'XRPUSDT'; // el stream dice SOL, la vela dice XRP
    server.broadcast(JSON.stringify(wrongSymbol));
    const wrongInterval = JSON.parse(kline('XRPUSDT', '4h', 1000, true)) as { data: { k: { i: string } } };
    wrongInterval.data.k.i = '1h';
    server.broadcast(JSON.stringify(wrongInterval));
    server.broadcast(kline('XRPUSDT', '4h', 5000, true));
    await vi.waitFor(() => expect(candles.map((c) => `${c.symbol}${c.interval}${c.openTime}`)).toEqual(['XRPUSDT4h5000']));
  });

  it('rechaza números mal escritos, campos de otro tipo y mensajes que no son objetos', async () => {
    start();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    const bad = (mutate: (m: { data: { k: Record<string, unknown> } }) => void) => {
      const m = JSON.parse(kline('SOLUSDT', '1h', 1000, true)) as { data: { k: Record<string, unknown> } };
      mutate(m);
      server.broadcast(JSON.stringify(m));
    };
    bad((m) => (m.data.k.o = 'abc'));
    bad((m) => (m.data.k.c = 101.5)); // número en vez de texto
    bad((m) => (m.data.k.o = '1e5'));
    bad((m) => (m.data.k.x = 'true'));
    bad((m) => (m.data.k.t = '1000'));
    bad((m) => (m.data.k.i = '1d'));
    server.broadcast('null');
    server.broadcast('[]');
    server.broadcast('"texto"');
    server.broadcast(kline('SOLUSDT', '1h', 7000, true));
    await vi.waitFor(() => expect(candles.map((c) => c.openTime)).toEqual([7000]));
    expect(sub?.status().state).toBe('open');
  });

  it('ws_message_invalid sale como mucho uno por minuto y vuelve a salir pasado el minuto', async () => {
    start();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    const invalid = () => logger.warn.mock.calls.filter(([, m]) => m === 'ws_message_invalid').length;
    for (let i = 0; i < 5; i++) server.broadcast('basura');
    server.broadcast(kline('SOLUSDT', '1h', 1, true));
    await vi.waitFor(() => expect(candles).toHaveLength(1));
    expect(invalid()).toBe(1);
    clock += 59_999;
    server.broadcast('basura');
    server.broadcast(kline('SOLUSDT', '1h', 2, true));
    await vi.waitFor(() => expect(candles).toHaveLength(2));
    expect(invalid()).toBe(1);
    clock += 1; // justo 60 s después del primero
    server.broadcast('basura');
    server.broadcast(kline('SOLUSDT', '1h', 3, true));
    await vi.waitFor(() => expect(candles).toHaveLength(3));
    expect(invalid()).toBe(2);
  });

  it('pide la ruta /market/stream con los 10 streams en minúsculas y no manda mensajes', async () => {
    const symbols = ['SOLUSDT', 'XRPUSDT', 'BNBUSDT', 'NEARUSDT', 'AAVEUSDT'];
    const ten = symbols.flatMap((symbol) => (['1h', '4h'] as const).map((interval) => ({ symbol, interval })));
    start({ series: ten });
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    const [requested] = server.requestedUrls();
    const url = new URL(requested ?? '', 'ws://x');
    expect(url.pathname).toBe('/market/stream');
    const streams = (url.searchParams.get('streams') ?? '').split('/');
    expect(streams).toHaveLength(10);
    expect(streams[0]).toBe('solusdt@kline_1h');
    expect(streams[9]).toBe('aaveusdt@kline_4h');
    expect(streams.every((s) => s === s.toLowerCase() && /^[a-z0-9]+usdt@kline_(1h|4h)$/.test(s))).toBe(true);
    server.broadcast(kline('SOLUSDT', '1h', 1, true));
    await vi.waitFor(() => expect(candles).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.received()).toEqual([]);
  });

  it('tras close() ningún callback se dispara, ni siquiera con el servidor mandando', async () => {
    start();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    await sub?.close();
    server.broadcast(kline('SOLUSDT', '1h', 1, true));
    server.dropClients();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(candles).toEqual([]);
    expect(opens).toHaveLength(1);
    expect(downs).toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(server.connections()).toBe(1);
  });

  it('close() es repetible y resuelve aunque no haya conexión', async () => {
    const dead = await startFakeWsServer();
    const deadUrl = dead.url;
    await dead.close();
    start({ url: deadUrl });
    await sub?.close();
    await sub?.close();
    expect(downs).toEqual([]);
  });

  it('tras close() no queda ningún timer (ni de conexión muerta ni de reconexión)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
    const until = async (cond: () => boolean) => {
      for (let i = 0; i < 500 && !cond(); i++) await tick();
      expect(cond()).toBe(true);
    };
    start();
    await until(() => opens.length === 1);
    expect(vi.getTimerCount()).toBe(1); // el de conexión muerta
    server.dropClients();
    await until(() => downs.length === 1);
    expect(vi.getTimerCount()).toBe(1); // el de la reconexión programada
    await sub?.close();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10_000);
    await tick();
    expect(server.connections()).toBe(1);
    expect(opens).toHaveLength(1);
  });
});
