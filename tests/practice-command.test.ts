// Prueba de integración de `pnpm practice`: corre el comando real (tsx) con una carpeta temporal como directorio de trabajo, así la
// caché SQLite y `data/practice/` quedan en la carpeta temporal y nunca en las del proyecto. Cubre la caché vacía (sale con 1, sin
// traza, con los dos comandos de sync), --help, argumentos inválidos y un arranque real con datos sintéticos que responde
// GET /api/sessions y termina en 0 con SIGTERM. Sin red externa (solo 127.0.0.1).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Candle, Interval } from '../src/exchange/types.js';
import { openCandleCache, saveBatch } from '../src/market/candle-cache.js';
import { saveFundingBatch, saveSymbolFilters } from '../src/market/funding-cache.js';
import { HOUR_MS, T0, testFilters } from './helpers/backtest-scenarios.js';
import { aggregate, candles5mFromLegs, funding8h, mixedLegs, SYMBOL } from './helpers/intraday-scenarios.js';

const ROOT = resolve(import.meta.dirname, '..');
const TSX = join(ROOT, 'node_modules', '.bin', 'tsx');
const SCRIPT = join(ROOT, 'src', 'commands', 'practice.ts');
const DAY = 24 * HOUR_MS;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tb46-cmd-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function run(args: readonly string[]) {
  const result = spawnSync(TSX, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', timeout: 60_000 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Un puerto libre ≥ 1024 (se abre uno y se cierra). */
function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

/** Llena la caché temporal con el escenario sintético; antes de la primera vela de cada serie se registra inicio de histórico. */
function fillCache(): void {
  const cache = openCandleCache(join(dir, 'data', 'candles', 'candles.db'));
  const c5 = candles5mFromLegs(mixedLegs);
  const series: Record<Interval, Candle[]> = { '5m': c5, '15m': aggregate(c5, '15m'), '1h': aggregate(c5, '1h'), '4h': [], '1d': aggregate(c5, '1d') };
  const step = { '5m': 5 * 60_000, '15m': 15 * 60_000, '1h': HOUR_MS, '4h': 4 * HOUR_MS, '1d': DAY };
  for (const interval of ['5m', '15m', '1h', '1d'] as const) {
    const candles = series[interval];
    const first = candles[0]?.openTime ?? T0;
    saveBatch(cache, { candles, gaps: [{ symbol: SYMBOL, interval, from: T0 - 3000 * DAY, to: first - step[interval], kind: 'listing' }] });
  }
  saveFundingBatch(cache, SYMBOL, funding8h(c5), { from: T0 - 3000 * DAY, to: (c5[c5.length - 1]?.openTime ?? T0) + 2 * HOUR_MS });
  saveSymbolFilters(cache, testFilters(SYMBOL), T0);
  cache.close();
}

describe('pnpm practice (comando real, carpeta temporal)', () => {
  it('con la caché vacía sale con 1, sin traza, con los dos comandos de sync y sin crear data/practice/', () => {
    const { status, stdout, stderr } = run([]);
    expect(status).toBe(1);
    expect(stdout).not.toContain('practice_ready');
    expect(stderr).toMatch(/pnpm candles:sync --symbol BTCUSDT --interval 5m --interval 15m --interval 1h --interval 1d --from \d{4}-\d{2}-\d{2}/);
    expect(stderr).toMatch(/pnpm funding:sync --symbol BTCUSDT --from \d{4}-\d{2}-\d{2}/);
    expect(stderr).not.toMatch(/\n\s+at /);
    expect(existsSync(join(dir, 'data', 'practice'))).toBe(false);
    expect(existsSync(join(ROOT, 'data', 'practice'))).toBe(false);
  });

  it('--help imprime el uso y sale con 0', () => {
    const { status, stdout, stderr } = run(['--help']);
    expect(status).toBe(0);
    expect(stdout).toContain('Uso: pnpm practice');
    expect(stderr).toBe('');
  });

  it.each([['--port', '80'], ['--port=abc'], ['--nada'], ['suelto']])('el argumento inválido %s sale con 1, con el uso y sin traza', (...args) => {
    const { status, stderr } = run(args);
    expect(status).toBe(1);
    expect(stderr).toContain('Uso: pnpm practice');
    expect(stderr).not.toMatch(/\n\s+at /);
    expect(existsSync(join(dir, 'data', 'practice'))).toBe(false);
  });

  it('con datos arranca en 127.0.0.1, responde GET /api/sessions y termina en 0 con SIGTERM', async () => {
    fillCache();
    const port = await freePort();
    const child = spawn(TSX, [SCRIPT, '--port', String(port)], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => child.once('exit', (code, signal) => done({ code, signal })));
    const killer = setTimeout(() => child.kill('SIGKILL'), 50_000);
    try {
      const deadline = Date.now() + 40_000;
      while (!stdout.includes('practice_ready') && child.exitCode === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      expect(stderr).toBe('');
      expect(stdout).toContain('practice_ready');
      const response = await fetch(`http://127.0.0.1:${port}/api/sessions`);
      expect(response.status).toBe(200);
      const body: unknown = await response.json();
      expect(body).toEqual({ items: [], nextBefore: null });
      expect(existsSync(join(dir, 'data', 'practice', 'practice.db'))).toBe(true);
      child.kill('SIGTERM');
      const { code } = await exit;
      expect(code).toBe(0);
      expect(stdout).toContain('practice_shutdown');
    } finally {
      clearTimeout(killer);
      child.kill('SIGKILL');
    }
    expect(existsSync(join(ROOT, 'data', 'practice'))).toBe(false);
  }, 60_000);

  it('con el puerto ocupado sale con 1 y sugiere otro puerto, sin traza', async () => {
    fillCache();
    const blocker = createServer();
    await new Promise<void>((ok) => blocker.listen(0, '127.0.0.1', ok));
    const address = blocker.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      const result = await new Promise<{ status: number | null; stderr: string }>((done) => {
        const child = spawn(TSX, [SCRIPT, '--port', String(port)], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
        child.once('exit', (code) => done({ status: code, stderr }));
        setTimeout(() => child.kill('SIGKILL'), 50_000).unref();
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('El puerto está ocupado');
      expect(result.stderr).toContain('pnpm practice --port');
      expect(result.stderr).not.toMatch(/\n\s+at /);
    } finally {
      blocker.close();
    }
  }, 60_000);
});
