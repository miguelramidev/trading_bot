// Prueba `runMain` (la lógica de src/index.ts) en el mismo proceso, con adaptador falso (sin red) y PGlite como base: con SIGINT o
// SIGTERM cierra el websocket y sale en 0; si todos los /time fallan arranca igual con offset 0; si el arranque del mercado falla sale en 1
// con el motivo, devuelve el turno y no deja el websocket abierto. La señal y `exit` se simulan con las dependencias de `runMain`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runMain, type MainDeps } from '../src/commands/run-main.js';
import { createDbGuard } from '../src/db/client.js';
import { createBinanceAdapter } from './helpers/fake-binance-module.js';
import { createTestDb } from './helpers/db.js';

type Signal = 'SIGINT' | 'SIGTERM';

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Arma `runMain` con adaptador falso y base PGlite; cuenta los websockets abiertos y cerrados. */
async function launch(env: Record<string, string> = {}) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const testDb = await createTestDb();
  const lines: string[] = [];
  const errors: string[] = [];
  const handlers = new Map<Signal, () => void>();
  const sockets = { opened: 0, closed: 0 };
  let exitCode: (code: number) => void = () => undefined;
  const exited = new Promise<number>((done) => (exitCode = done));
  const deps: MainDeps = {
    argv: [],
    env: { DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/db' },
    logOutput: { write: (line) => lines.push(line) },
    confirmIo: { input: process.stdin, output: process.stdout },
    printError: (message) => errors.push(message),
    exit: (code) => exitCode(code),
    onSignal: (signal, handler) => handlers.set(signal, handler),
    createAdapter: (config, logger) => {
      const adapter = createBinanceAdapter(config, logger);
      const subscribe = adapter.subscribeKlines.bind(adapter);
      adapter.subscribeKlines = (series, subscriptionHandlers) => {
        sockets.opened += 1;
        const subscription = subscribe(series, subscriptionHandlers);
        return {
          ...subscription,
          close: async () => {
            await subscription.close();
            sockets.closed += 1;
          },
        };
      };
      return adapter;
    },
    createDb: (_url, logger) => ({ db: testDb.db, run: createDbGuard(logger), close: testDb.close }),
    now: Date.now,
    sleep: () => Promise.resolve(),
  };
  return { run: runMain(deps), exited, handlers, sockets, out: () => lines.join(''), errors };
}

describe('runMain con adaptador falso y base PGlite', () => {
  it.each(['SIGINT', 'SIGTERM'] as const)('con %s cierra el websocket y termina en 0', async (signal) => {
    const proc = await launch();
    await proc.run;
    expect(proc.out()).toContain('"msg":"market_ready"');
    expect(proc.sockets.opened).toBeGreaterThan(0);
    proc.handlers.get(signal)?.();
    expect(await proc.exited).toBe(0);
    expect(proc.out()).toContain(`"reason":"${signal}"`);
    expect(proc.out()).toContain('"msg":"shutdown"');
    expect(proc.sockets.closed).toBe(proc.sockets.opened);
    expect(proc.errors).toEqual([]);
  }, 40_000);

  it('si todos los /time fallan arranca igual con offset 0, avisa clock_sync_failed y no sale con 1', async () => {
    const proc = await launch({ FAKE_BINANCE_TIME_FAIL: '1' });
    await proc.run;
    expect(proc.out()).toContain('"msg":"market_ready"');
    expect(proc.out()).toContain('"msg":"clock_sync_failed"');
    expect(proc.out()).toContain('"clockOffsetMs":0');
    expect(proc.out()).not.toContain('"msg":"market_start_failed"');
    proc.handlers.get('SIGTERM')?.();
    expect(await proc.exited).toBe(0);
    expect(proc.errors).toEqual([]);
  }, 40_000);

  it('si el arranque del mercado falla termina en 1, registra market_start_failed y no deja el websocket abierto', async () => {
    const proc = await launch({ FAKE_BINANCE_FAIL: '1' });
    await proc.run;
    expect(await proc.exited).toBe(1);
    expect(proc.sockets.opened).toBeGreaterThan(0);
    expect(proc.out()).toContain('"msg":"market_start_failed"');
    expect(proc.sockets.closed).toBe(proc.sockets.opened);
    expect(proc.errors.join('\n')).toContain('fallo de prueba del REST');
    expect(proc.out()).not.toContain('"msg":"market_ready"');
  }, 40_000);
});
