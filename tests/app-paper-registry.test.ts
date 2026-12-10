// Prueba el cierre de `startApp` con `paper.registry` (TB-38): stop() espera lo que el runner tenía en cola, libera el turno y cierra el
// feed; stop({ release: false }) no libera el turno (otra máquina ya lo tomó) pero igual cierra. Store falso y adaptador falso: sin red ni base.
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startApp, type App } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { parseMarketConfig } from '../src/config/market.js';
import { defaultPaperConfig } from '../src/config/paper.js';
import { INTERVAL_MS, type SeriesKey } from '../src/exchange/types.js';
import { buildPaperRun, type PaperStore } from '../src/tracking/paper-runner.js';
import { createFakeExchange, makeCandles } from './helpers/fake-exchange.js';

const H = INTERVAL_MS['1h'];
const T0 = Date.UTC(2025, 11, 1);
const RUN_START = T0 + 5 * H;
const SYMBOL = 'SOLUSDT';
const key = (interval: SeriesKey['interval']): SeriesKey => ({ symbol: SYMBOL, interval });
const config = parseMarketConfig({ symbols: [SYMBOL], intervals: ['1h', '4h', '1d'], historyCandles: 5 });
const env = parseEnv({ DATABASE_URL: 'postgres://trading:trading@localhost:5432/trading_bot' });
const logger = pino({ level: 'silent' });
const lease = { holder: 'inst-A', host: 'host-A', ttlMs: defaultPaperConfig.leaseTtlMs };

function seeded() {
  const exchange = createFakeExchange();
  exchange.setRest(key('1h'), makeCandles(key('1h'), T0, 5));
  exchange.setRest(key('4h'), makeCandles(key('4h'), T0 - 8 * H, 3));
  exchange.setRest(key('1d'), makeCandles(key('1d'), T0 - 2 * INTERVAL_MS['1d'], 2));
  return exchange;
}

function fakeStore() {
  const store = {
    renewLease: vi.fn(() => Promise.resolve(true)),
    releaseLease: vi.fn(() => Promise.resolve(true)),
    loadRecorded: vi.fn(() => Promise.resolve({ signals: [], decisions: [], outcomes: [] })),
    recordCloseEffects: vi.fn(() => Promise.resolve({ signals: [], outcomes: [], closeAlerts: [] })),
    markNotified: vi.fn(() => Promise.resolve(true)),
    markNotifyError: vi.fn(() => Promise.resolve(true)),
    markCloseAlertSent: vi.fn(() => Promise.resolve(true)),
    markOutcomeNotified: vi.fn(() => Promise.resolve(true)),
    markOutcomeNotifyError: vi.fn(() => Promise.resolve(true)),
    listPendingNotifications: vi.fn(() => Promise.resolve([])),
    listPendingCloseAlerts: vi.fn(() => Promise.resolve([])),
    listPendingOutcomes: vi.fn(() => Promise.resolve([])),
  };
  return store as typeof store & PaperStore;
}

async function start(store: PaperStore) {
  const exchange = seeded();
  const app = await startApp({
    env,
    logger,
    adapter: exchange,
    config,
    paper: {
      run: buildPaperRun(RUN_START, [SYMBOL]),
      config: defaultPaperConfig,
      registry: { store, notify: () => Promise.resolve({ messageId: null }), runId: 1, lease, recorded: { signals: [], decisions: [], outcomes: [] } },
    },
  });
  return { app, exchange };
}

let running: App | null = null;
afterEach(async () => {
  await running?.stop({ release: false }).catch(() => undefined);
  running = null;
});

describe('startApp con registro: stop()', () => {
  it('libera el turno propio y cierra el feed', async () => {
    const store = fakeStore();
    const { app, exchange } = await start(store);
    running = app;
    expect(store.releaseLease).not.toHaveBeenCalled();
    await app.stop();
    expect(store.releaseLease).toHaveBeenCalledTimes(1);
    expect(store.releaseLease).toHaveBeenCalledWith(1, 'inst-A');
    expect(exchange.closed).toBe(true);
  });

  it('stop({ release: false }) no libera el turno pero igual cierra el feed', async () => {
    const store = fakeStore();
    const { app, exchange } = await start(store);
    running = app;
    await app.stop({ release: false });
    expect(store.releaseLease).not.toHaveBeenCalled();
    expect(exchange.closed).toBe(true);
  });

  it('espera lo que el runner tenía en cola antes de liberar el turno', async () => {
    const store = fakeStore();
    let unblock: () => void = () => undefined;
    store.listPendingNotifications.mockImplementation(() => new Promise((resolve) => (unblock = () => resolve([]))));
    const { app } = await start(store);
    running = app;
    await vi.waitFor(() => expect(store.listPendingNotifications).toHaveBeenCalled());

    let stopped = false;
    const stopping = app.stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBe(false);
    expect(store.releaseLease).not.toHaveBeenCalled();

    unblock();
    await stopping;
    expect(store.releaseLease).toHaveBeenCalledWith(1, 'inst-A');
  });

  it('si liberar el turno falla (base caída), stop() igual cierra el feed y no rechaza', async () => {
    const store = fakeStore();
    store.releaseLease.mockRejectedValue(new Error('connection terminated'));
    const { app, exchange } = await start(store);
    running = app;
    await expect(app.stop()).resolves.toBeUndefined();
    expect(exchange.closed).toBe(true);
  });

  it('sin registry (modo en memoria) stop() no toca ningún store', async () => {
    const exchange = seeded();
    const app = await startApp({ env, logger, adapter: exchange, config, paper: { run: buildPaperRun(RUN_START, [SYMBOL]), config: defaultPaperConfig } });
    running = app;
    await expect(app.stop()).resolves.toBeUndefined();
    expect(exchange.closed).toBe(true);
  });
});
