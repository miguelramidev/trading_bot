// Tests de los argumentos de `pnpm backtest --strategy trend` y de su derivación desde `parseBacktestCommand`.
import { describe, expect, it } from 'vitest';
import { BacktestArgsError, parseBacktestArgs, parseBacktestCommand } from './backtest-args.js';
import { parseTrendBacktestArgs } from './backtest-trend-args.js';

const NOW = Date.parse('2026-03-10T12:07:00Z');
const BASE = ['--strategy', 'trend', '--symbol', 'btcusdt', '--from', '2021-01-01', '--to', '2021-12-31'];

describe('parseTrendBacktestArgs', () => {
  it('la variante a es el stop por ATR y la b el de swing; el --to es inclusivo', () => {
    const a = parseTrendBacktestArgs([...BASE, '--trend-variant', 'a'], NOW);
    expect(a).toMatchObject({ symbol: 'BTCUSDT', stop: 'atr', from: Date.parse('2021-01-01T00:00:00Z'), to: Date.parse('2022-01-01T00:00:00Z') });
    expect(a.command).toEqual({ strategy: 'trend', symbol: 'btcusdt', from: '2021-01-01', to: '2021-12-31', trendVariant: 'a' });
    expect(parseTrendBacktestArgs([...BASE, '--trend-variant', 'b'], NOW).stop).toBe('swing');
  });

  it('--to no pasa de la última vela de 5m cerrada', () => {
    const request = parseTrendBacktestArgs(['--strategy', 'trend', '--symbol', 'BTCUSDT', '--trend-variant', 'a', '--from', '2026-03-01', '--to', '2026-03-10'], NOW);
    expect(request.to).toBe(Date.parse('2026-03-10T12:05:00Z'));
  });

  it.each([
    ['sin --trend-variant', BASE, /Falta --trend-variant/],
    ['variante inválida', [...BASE, '--trend-variant', 'c'], /debe ser a o b/],
    ['sin --symbol', ['--strategy', 'trend', '--trend-variant', 'a', '--from', '2021-01-01', '--to', '2021-02-01'], /Falta --symbol/],
    ['--symbol all', [...BASE.slice(0, 2), '--symbol', 'all', ...BASE.slice(4), '--trend-variant', 'a'], /un solo par/],
    ['sin --from', ['--strategy', 'trend', '--symbol', 'BTCUSDT', '--trend-variant', 'a', '--to', '2021-02-01'], /Falta --from/],
    ['fecha inválida', ['--strategy', 'trend', '--symbol', 'BTCUSDT', '--trend-variant', 'a', '--from', '2021-02-30', '--to', '2021-12-31'], /fecha AAAA-MM-DD válida/],
    ['--from posterior a --to', ['--strategy', 'trend', '--symbol', 'BTCUSDT', '--trend-variant', 'a', '--from', '2021-03-01', '--to', '2021-02-01'], /anterior/],
    ['opción de otra estrategia', [...BASE, '--trend-variant', 'a', '--dca-tp', '0.01'], /--dca-tp no se usa con --strategy trend/],
    ['--mode', [...BASE, '--trend-variant', 'a', '--mode', 'single'], /--mode no se usa/],
    ['--capital', [...BASE, '--trend-variant', 'a', '--capital', 'fixed'], /--capital no se usa/],
    ['opción desconocida', [...BASE, '--trend-variant', 'a', '--foo', 'x'], /foo/],
  ])('rechaza: %s', (_name, argv, message) => {
    expect(() => parseTrendBacktestArgs(argv, NOW)).toThrow(BacktestArgsError);
    expect(() => parseTrendBacktestArgs(argv, NOW)).toThrow(message);
  });
});

describe('parseBacktestCommand', () => {
  it('deriva trend a su lector y el resto al clásico', () => {
    expect(parseBacktestCommand([...BASE, '--trend-variant', 'a'], ['BTCUSDT'], NOW).kind).toBe('trend');
    const classic = parseBacktestCommand(['--strategy', 'dca', '--symbol', 'BTCUSDT', '--from', '2021-01-01', '--to', '2021-02-01'], ['BTCUSDT'], NOW);
    expect(classic.kind).toBe('classic');
  });

  it('--trend-variant sin --strategy trend da error', () => {
    const argv = ['--strategy', 'dca', '--symbol', 'BTCUSDT', '--trend-variant', 'a', '--from', '2021-01-01', '--to', '2021-02-01'];
    expect(() => parseBacktestCommand(argv, ['BTCUSDT'], NOW)).toThrow(/solo se usa con --strategy trend/);
  });

  it('all no incluye trend, y el lector clásico no acepta trend', () => {
    const all = parseBacktestCommand(['--strategy', 'all', '--symbol', 'BTCUSDT', '--from', '2021-01-01', '--to', '2021-02-01'], ['BTCUSDT'], NOW);
    expect(all.kind === 'classic' && all.request.strategies).not.toContain('trend');
    expect(() => parseBacktestArgs([...BASE, '--trend-variant', 'a'], ['BTCUSDT'], NOW)).toThrow(BacktestArgsError);
  });
});
