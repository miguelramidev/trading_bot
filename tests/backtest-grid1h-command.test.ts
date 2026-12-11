// Prueba de integración de `pnpm backtest --strategy grid1h`: corre el comando real (tsx) con una carpeta temporal como directorio de
// trabajo (caché y salida quedan ahí). La caché se llena con el escenario sintético de `tests/helpers/intraday-scenarios.ts`. Sin red.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Candle, Interval } from '../src/exchange/types.js';
import { openCandleCache, saveBatch } from '../src/market/candle-cache.js';
import { saveFundingBatch, saveSymbolFilters } from '../src/market/funding-cache.js';
import { aggregate, candles5mFromLegs, funding8h, mixedLegs, SYMBOL } from './helpers/intraday-scenarios.js';
import { HOUR_MS, T0, testFilters } from './helpers/backtest-scenarios.js';

const ROOT = resolve(import.meta.dirname, '..');
const TSX = join(ROOT, 'node_modules', '.bin', 'tsx');
const SCRIPT = join(ROOT, 'src', 'commands', 'backtest.ts');
const DAY = 24 * HOUR_MS;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tb44-cmd-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const stepOf = (i: Interval): number => ({ '5m': 5 * 60_000, '15m': 15 * 60_000, '1h': HOUR_MS, '4h': 4 * HOUR_MS, '1d': DAY })[i];

function fillCache(intervals: readonly Interval[] = ['5m', '15m', '1h', '1d']): void {
  const cache = openCandleCache(join(dir, 'data', 'candles', 'candles.db'));
  const c5 = candles5mFromLegs(mixedLegs);
  const series: Record<Interval, Candle[]> = { '5m': c5, '15m': aggregate(c5, '15m'), '1h': aggregate(c5, '1h'), '4h': [], '1d': aggregate(c5, '1d') };
  for (const interval of intervals) {
    const candles = series[interval];
    const first = candles[0]?.openTime ?? T0;
    const gaps = interval === '5m' ? [] : [{ symbol: SYMBOL, interval, from: T0 - 400 * DAY, to: first - stepOf(interval), kind: 'listing' as const }];
    saveBatch(cache, { candles, gaps });
  }
  saveFundingBatch(cache, SYMBOL, funding8h(c5), { from: T0 - DAY, to: (c5[c5.length - 1]?.openTime ?? T0) + 2 * HOUR_MS });
  saveSymbolFilters(cache, testFilters(SYMBOL), T0);
  cache.close();
}

function run(args: readonly string[]) {
  const r = spawnSync(TSX, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const argsOf = (window: string, from = '2024-01-01', to = '2024-01-10') => ['--strategy', 'grid1h', '--symbol', 'BTCUSDT', '--grid-window', window, '--from', from, '--to', to];
const outDir = () => join(dir, 'data', 'backtest');

describe('pnpm backtest --strategy grid1h (comando real, carpeta temporal)', () => {
  it('escribe el JSON kind grid1h y una línea grid1h en variants.jsonl', () => {
    fillCache();
    const { status, stdout, stderr } = run(argsOf('24'));
    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(stdout).toContain('JSON:');
    const files = readdirSync(outDir());
    const json = files.find((f) => f.endsWith('-grid1h-24-btcusdt.json'));
    expect(json).toBeDefined();
    const report = JSON.parse(readFileSync(join(outDir(), json ?? ''), 'utf8')) as Record<string, unknown>;
    expect(report).toMatchObject({ kind: 'grid1h', symbol: 'BTCUSDT' });
    expect(report.command).toBe('pnpm backtest --strategy grid1h --symbol BTCUSDT --grid-window 24 --from 2024-01-01 --to 2024-01-10');
    expect(report).toHaveProperty('costsX2');
    const lines = readFileSync(join(outDir(), 'variants.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ strategies: ['grid1h'], tried: { grid1h: 1 }, params: { gridWindowHours: 24, capital: 'compound' }, symbols: ['BTCUSDT'] });
  });

  it('24 y 48 sobre el mismo período dejan dos archivos y dos variantes', () => {
    fillCache();
    expect(run(argsOf('24')).status).toBe(0);
    expect(run(argsOf('48')).status).toBe(0);
    expect(readFileSync(join(outDir(), 'variants.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2);
    expect(readdirSync(outDir()).filter((f) => f.endsWith('.json'))).toHaveLength(2);
    expect(readdirSync(outDir()).some((f) => f.endsWith('-grid1h-48-btcusdt.json'))).toBe(true);
  });

  it('--grid-window inválido termina en 1 con el uso, sin traza ni archivos', () => {
    const { status, stderr } = run(argsOf('12'));
    expect(status).toBe(1);
    expect(stderr).toContain('Uso: pnpm backtest --strategy grid1h');
    expect(stderr).not.toMatch(/\n\s+at /);
    expect(existsSync(join(outDir(), 'variants.jsonl'))).toBe(false);
  });

  it('sin velas de 5m el error trae candles:sync y no registra la variante', () => {
    fillCache(['15m', '1h', '1d']);
    const { status, stderr } = run(argsOf('24'));
    expect(status).toBe(1);
    expect(stderr).toContain('pnpm candles:sync --symbol BTCUSDT --interval 5m --from ');
    expect(stderr).not.toMatch(/\n\s+at /);
    expect(existsSync(join(outDir(), 'variants.jsonl'))).toBe(false);
  });
});
