// Prueba de integración de `pnpm backtest --strategy trend`: corre el comando real (tsx) con una carpeta temporal como directorio de
// trabajo, así la caché SQLite (`data/candles/candles.db`) y la salida (`data/backtest/`) quedan en la carpeta temporal y nunca en
// las del proyecto. La caché se llena con el escenario sintético de `tests/helpers/intraday-scenarios.ts`. Sin red.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Candle, Interval } from '../src/exchange/types.js';
import { openCandleCache, saveBatch, type CandleCache } from '../src/market/candle-cache.js';
import { saveFundingBatch, saveSymbolFilters } from '../src/market/funding-cache.js';
import { aggregate, candles5mFromLegs, funding8h, mixedLegs, SYMBOL } from './helpers/intraday-scenarios.js';
import { HOUR_MS, T0, testFilters } from './helpers/backtest-scenarios.js';

const ROOT = resolve(import.meta.dirname, '..');
const TSX = join(ROOT, 'node_modules', '.bin', 'tsx');
const SCRIPT = join(ROOT, 'src', 'commands', 'backtest.ts');
const DAY = 24 * HOUR_MS;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tb43-cmd-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Fill {
  intervals?: readonly Interval[];
  funding?: boolean;
  filters?: boolean;
}

/** Llena la caché temporal con el escenario `mixedLegs`; lo que falta antes del escenario se registra como inicio de histórico. */
function fillCache(fill: Fill = {}): CandleCache {
  const { intervals = ['5m', '15m', '1h', '1d'], funding = true, filters = true } = fill;
  const cache = openCandleCache(join(dir, 'data', 'candles', 'candles.db'));
  const c5 = candles5mFromLegs(mixedLegs);
  const series: Record<Interval, Candle[]> = { '5m': c5, '15m': aggregate(c5, '15m'), '1h': aggregate(c5, '1h'), '4h': [], '1d': aggregate(c5, '1d') };
  for (const interval of intervals) {
    const candles = series[interval];
    const first = candles[0]?.openTime ?? T0;
    const gaps = interval === '5m' ? [] : [{ symbol: SYMBOL, interval, from: T0 - 400 * DAY, to: first - stepOf(interval), kind: 'listing' as const }];
    saveBatch(cache, { candles, gaps });
  }
  if (funding) saveFundingBatch(cache, SYMBOL, funding8h(c5), { from: T0 - DAY, to: (c5[c5.length - 1]?.openTime ?? T0) + 2 * HOUR_MS });
  if (filters) saveSymbolFilters(cache, testFilters(SYMBOL), T0);
  return cache;
}

function stepOf(interval: Interval): number {
  return { '5m': 5 * 60_000, '15m': 15 * 60_000, '1h': HOUR_MS, '4h': 4 * HOUR_MS, '1d': DAY }[interval];
}

function run(args: readonly string[]) {
  const result = spawnSync(TSX, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', timeout: 120_000 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const argsOf = (variant: 'a' | 'b', from = '2024-01-01', to = '2024-01-10') => ['--strategy', 'trend', '--symbol', 'BTCUSDT', '--trend-variant', variant, '--from', from, '--to', to];
const outDir = () => join(dir, 'data', 'backtest');

describe('pnpm backtest --strategy trend (comando real, carpeta temporal)', () => {
  it('con datos completos escribe el informe, el JSON y la línea trend en variants.jsonl dentro de la carpeta temporal', () => {
    fillCache().close();
    const { status, stdout, stderr } = run(argsOf('a'));
    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(stdout).toContain('JSON:');
    const files = readdirSync(outDir());
    const json = files.find((f) => f.endsWith('-trend-a-btcusdt.json'));
    expect(json).toBeDefined();
    expect(files).toContain('variants.jsonl');
    const lines = readFileSync(join(outDir(), 'variants.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(record.strategies).toEqual(['trend']);
    const report = JSON.parse(readFileSync(join(outDir(), json ?? ''), 'utf8')) as Record<string, unknown>;
    expect(report).toMatchObject({ kind: 'trend', symbol: 'BTCUSDT', stop: 'atr' });
    expect(report.command).toBe('pnpm backtest --strategy trend --symbol BTCUSDT --trend-variant a --from 2024-01-01 --to 2024-01-10');
    expect(record).toMatchObject({ params: { trendStop: 'atr', capital: 'compound' }, tried: { trend: 1 }, symbols: ['BTCUSDT'] });
    expect(report).toHaveProperty('costsX2');
    expect(report).toHaveProperty('verdict');
  });

  it('el capital inicial es 100 USDT y el riesgo publicado coincide con el de la estrategia', () => {
    fillCache().close();
    const { status, stdout } = run(argsOf('a'));
    expect(status).toBe(0);
    expect(stdout).toContain('Capital: 100 USDT');
    const file = readdirSync(outDir()).find((f) => f.endsWith('-trend-a-btcusdt.json')) ?? '';
    const json = JSON.parse(readFileSync(join(outDir(), file), 'utf8')) as {
      assumptions: { initialCapital: number; configs: { risk: unknown; trend: { risk: unknown } } };
    };
    expect(json.assumptions.initialCapital).toBe(100);
    expect(json.assumptions.configs.risk).toBeDefined();
    expect(json.assumptions.configs.risk).toEqual(json.assumptions.configs.trend.risk);
  });

  it('A y B sobre el mismo período suman dos variantes de trend', () => {
    fillCache().close();
    expect(run(argsOf('a')).status).toBe(0);
    expect(run(argsOf('b')).status).toBe(0);
    const lines = readFileSync(join(outDir(), 'variants.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(readdirSync(outDir()).filter((f) => f.endsWith('.json'))).toHaveLength(2);
    expect(lines[0]).not.toEqual(lines[1]);
    expect(JSON.parse(lines[1] ?? '{}')).toMatchObject({ params: { trendStop: 'swing' } });
    const second = readdirSync(outDir()).find((f) => f.endsWith('-trend-b-btcusdt.json')) ?? '';
    const report = JSON.parse(readFileSync(join(outDir(), second), 'utf8')) as { stop: string; variants: { count: unknown } };
    expect(report.stop).toBe('swing');
    expect(JSON.stringify(report.variants.count)).toMatch(/2/);
  });

  it('--to después de la última vela de 5m se recorta sin error', () => {
    fillCache().close();
    const { status, stdout } = run(argsOf('b', '2024-01-01', '2030-01-01'));
    expect(status).toBe(0);
    expect(stdout).toContain('JSON:');
  });

  it('sin velas de 5m el error trae el comando candles:sync con --interval 5m y no escribe nada', () => {
    fillCache({ intervals: ['15m', '1h', '1d'] }).close();
    const { status, stderr } = run(argsOf('a'));
    expect(status).toBe(1);
    expect(stderr).toMatch(/pnpm candles:sync --symbol BTCUSDT --interval 5m --from \d{4}-\d{2}-\d{2}/);
    expect(stderr).not.toMatch(/\n\s+at /);
    expect(existsSync(join(outDir(), 'variants.jsonl'))).toBe(false);
  });

  it.each(['15m', '1h', '1d'] as const)('sin velas de %s el error trae el comando candles:sync de esa temporalidad', (missing) => {
    fillCache({ intervals: (['5m', '15m', '1h', '1d'] as const).filter((i) => i !== missing) }).close();
    const { status, stderr } = run(argsOf('a'));
    expect(status).toBe(1);
    expect(stderr).toContain(`pnpm candles:sync --symbol BTCUSDT --interval ${missing} --from `);
    expect(existsSync(join(outDir(), 'variants.jsonl'))).toBe(false);
  });

  it('sin funding el error trae el comando funding:sync', () => {
    fillCache({ funding: false }).close();
    const { status, stderr } = run(argsOf('a'));
    expect(status).toBe(1);
    expect(stderr).toMatch(/pnpm funding:sync --from \d{4}-\d{2}-\d{2}/);
    expect(existsSync(join(outDir(), 'variants.jsonl'))).toBe(false);
  });

  it('sin filtros del par el error trae el comando funding:sync con el par', () => {
    fillCache({ filters: false }).close();
    const { status, stderr } = run(argsOf('a'));
    expect(status).toBe(1);
    expect(stderr).toContain('pnpm funding:sync --from <AAAA-MM-DD> --symbol BTCUSDT');
  });

  it('un argumento inválido termina en 1 con el uso y sin traza', () => {
    const { status, stderr } = run(['--strategy', 'trend', '--symbol', 'all', '--trend-variant', 'a', '--from', '2024-01-01', '--to', '2024-01-10']);
    expect(status).toBe(1);
    expect(stderr).toContain('Uso: pnpm backtest --strategy trend');
    expect(stderr).not.toMatch(/\n\s+at /);
  });

  it('período de 1 día: termina con un mensaje claro, sin traza ni archivos a medias', () => {
    fillCache().close();
    const { status, stderr } = run(argsOf('a', '2024-01-02', '2024-01-02'));
    expect(status).toBe(1);
    expect(stderr).not.toMatch(/\n\s+at /);
    expect(stderr).toMatch(/período|periodo|día/i);
    expect(existsSync(join(outDir(), 'variants.jsonl'))).toBe(false);
  });
});
