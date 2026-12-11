// Prueba la derivación de `parseBacktestCommand` hacia el lector del grid de 1h (kind 'grid1h') y sus cruces con --grid-window y --trend-variant.
import { describe, expect, it } from 'vitest';
import { BacktestArgsError, parseBacktestCommand } from './backtest-args.js';

const NOW = Date.parse('2026-03-10T12:07:00Z');
const PERIOD = ['--from', '2021-01-01', '--to', '2021-12-31'];
const GRID = ['--strategy', 'grid1h', '--symbol', 'BTCUSDT', '--grid-window', '48', ...PERIOD];

describe('parseBacktestCommand con grid1h', () => {
  it('grid1h devuelve kind grid1h con su pedido', () => {
    const c = parseBacktestCommand(GRID, ['BTCUSDT'], NOW);
    expect(c.kind).toBe('grid1h');
    expect(c.request).toMatchObject({ symbol: 'BTCUSDT', windowHours: 48 });
  });

  it('trend y las demás siguen yendo a sus lectores', () => {
    expect(parseBacktestCommand(['--strategy', 'trend', '--symbol', 'BTCUSDT', '--trend-variant', 'a', ...PERIOD], ['BTCUSDT'], NOW).kind).toBe('trend');
    expect(parseBacktestCommand(['--strategy', 'dca', '--symbol', 'BTCUSDT', ...PERIOD], ['BTCUSDT'], NOW).kind).toBe('classic');
  });

  it.each(['dca', 'trend', 'grid', 'all'])('--grid-window con --strategy %s da error', (strategy) => {
    const argv = ['--strategy', strategy, '--symbol', 'BTCUSDT', '--grid-window', '24', '--trend-variant', 'a', ...PERIOD].filter((_, i, a) => !(strategy !== 'trend' && a[i - 1] === '--trend-variant') && !(strategy !== 'trend' && a[i] === '--trend-variant'));
    expect(() => parseBacktestCommand(argv, ['BTCUSDT'], NOW)).toThrow(BacktestArgsError);
    expect(() => parseBacktestCommand(argv, ['BTCUSDT'], NOW)).toThrow(/--grid-window solo se usa con --strategy grid1h/);
  });

  it('--trend-variant con grid1h da error', () => {
    expect(() => parseBacktestCommand([...GRID, '--trend-variant', 'a'], ['BTCUSDT'], NOW)).toThrow(/--trend-variant solo se usa con --strategy trend/);
  });

  it('el lector clásico no acepta --strategy grid1h', () => {
    expect(() => parseBacktestCommand(['--strategy', 'dca', '--symbol', 'BTCUSDT', ...PERIOD, '--grid-window', '24'], ['BTCUSDT'], NOW)).toThrow(BacktestArgsError);
  });

  it('all no incluye grid1h', () => {
    const all = parseBacktestCommand(['--strategy', 'all', '--symbol', 'BTCUSDT', ...PERIOD], ['BTCUSDT'], NOW);
    expect(all.kind).toBe('classic');
    expect(all.kind === 'classic' && all.request.strategies).not.toContain('grid1h');
  });
});
