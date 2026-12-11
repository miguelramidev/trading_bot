// Prueba los argumentos de `pnpm backtest --strategy grid1h` (parseGridHourlyBacktestArgs): casos válidos con 24 y 48, faltantes,
// ventana inválida, par inválido, fechas y opciones ajenas; y que singleSymbolPeriod no cambió los mensajes de `trend`.
import { describe, expect, it } from 'vitest';
import { parseTrendBacktestArgs } from './backtest-trend-args.js';
import { BacktestArgsError, singleSymbolPeriod } from './backtest-common.js';
import { GRID1H_USAGE, parseGridHourlyBacktestArgs } from './backtest-grid1h-args.js';

const NOW = Date.parse('2026-03-10T12:07:00Z');
const argsOf = (over: Record<string, string | undefined> = {}): string[] => {
  const base: Record<string, string | undefined> = { strategy: 'grid1h', symbol: 'btcusdt', 'grid-window': '24', from: '2021-01-01', to: '2021-12-31' };
  return Object.entries({ ...base, ...over }).flatMap(([k, v]) => (v === undefined ? [] : [`--${k}`, v]));
};

describe('parseGridHourlyBacktestArgs: casos válidos', () => {
  it.each([[24], [48]] as const)('lee la ventana de %i velas, el par en mayúsculas y el --to inclusivo', (window) => {
    const r = parseGridHourlyBacktestArgs(argsOf({ 'grid-window': String(window) }), NOW);
    expect(r).toEqual({
      symbol: 'BTCUSDT',
      from: Date.parse('2021-01-01T00:00:00Z'),
      to: Date.parse('2022-01-01T00:00:00Z'),
      windowHours: window,
      command: { strategy: 'grid1h', symbol: 'btcusdt', from: '2021-01-01', to: '2021-12-31', gridWindow: window },
    });
  });

  it('recorta --to a la última vela de 5m cerrada', () => {
    const r = parseGridHourlyBacktestArgs(argsOf({ from: '2026-03-01', to: '2026-03-10' }), NOW);
    expect(r.to).toBe(Date.parse('2026-03-10T12:05:00Z'));
  });

  it('--to en el futuro lejano también se recorta', () => {
    expect(parseGridHourlyBacktestArgs(argsOf({ from: '2026-03-01', to: '2030-01-01' }), NOW).to).toBe(Date.parse('2026-03-10T12:05:00Z'));
  });
});

describe('parseGridHourlyBacktestArgs: errores', () => {
  it.each([
    ['sin --grid-window', { 'grid-window': undefined }, /Falta --grid-window/],
    ['sin --symbol', { symbol: undefined }, /Falta --symbol/],
    ['sin --from', { from: undefined }, /Falta --from/],
    ['sin --to', { to: undefined }, /Falta --to/],
    ['--grid-window 12', { 'grid-window': '12' }, /24 o 48/],
    ['--grid-window 25', { 'grid-window': '25' }, /24 o 48/],
    ['--grid-window 024', { 'grid-window': '024' }, /24 o 48/],
    ['--grid-window 24.0', { 'grid-window': '24.0' }, /24 o 48/],
    ['--grid-window abc', { 'grid-window': 'abc' }, /24 o 48/],
    ['--grid-window vacío', { 'grid-window': '' }, /24 o 48/],
    ['--symbol all', { symbol: 'all' }, /un solo par/],
    ['símbolo sin USDT', { symbol: 'BTCEUR' }, /un solo par en USDT/],
    ['símbolo vacío', { symbol: '' }, /un solo par en USDT/],
    ['fecha inexistente', { from: '2021-02-30' }, /fecha AAAA-MM-DD válida/],
    ['fecha con otro formato', { to: '31/12/2021' }, /fecha AAAA-MM-DD válida/],
    ['--from posterior a --to', { from: '2021-03-01', to: '2021-02-01' }, /anterior/],
    ['--from en el futuro', { from: '2027-01-01', to: '2027-02-01' }, /anterior/],
  ])('rechaza: %s', (_name, over, message) => {
    const argv = argsOf(over);
    expect(() => parseGridHourlyBacktestArgs(argv, NOW)).toThrow(BacktestArgsError);
    expect(() => parseGridHourlyBacktestArgs(argv, NOW)).toThrow(message);
  });

  it.each([
    ['mode', 'single'],
    ['capital', 'fixed'],
    ['trend-variant', 'a'],
    ['dca-tp', '0.01'],
    ['dca-orders', '3'],
    ['dca-min-stop', '0.01'],
    ['daily-filter', 'on'],
    ['grid-range', '30'],
    ['breakout-timeframe', '4h'],
  ])('rechaza la opción ajena --%s y la nombra', (flag, value) => {
    const argv = [...argsOf(), `--${flag}`, value];
    expect(() => parseGridHourlyBacktestArgs(argv, NOW)).toThrow(BacktestArgsError);
    expect(() => parseGridHourlyBacktestArgs(argv, NOW)).toThrow(new RegExp(`--${flag} no se usa con --strategy grid1h`));
  });

  it('rechaza una opción desconocida y un argumento suelto', () => {
    expect(() => parseGridHourlyBacktestArgs([...argsOf(), '--foo', 'x'], NOW)).toThrow(/foo/);
    expect(() => parseGridHourlyBacktestArgs([...argsOf(), 'suelto'], NOW)).toThrow(BacktestArgsError);
  });

  it('todos los errores traen el uso', () => {
    expect(() => parseGridHourlyBacktestArgs(argsOf({ 'grid-window': '12' }), NOW)).toThrow(GRID1H_USAGE);
    expect(() => parseGridHourlyBacktestArgs([...argsOf(), '--foo', 'x'], NOW)).toThrow(GRID1H_USAGE);
  });
});

describe('singleSymbolPeriod', () => {
  const usage = 'USO-X';
  it('devuelve par en mayúsculas y período con --to inclusivo', () => {
    expect(singleSymbolPeriod({ symbol: 'ethusdt', from: '2021-01-01', to: '2021-01-02' }, usage, NOW)).toEqual({
      symbol: 'ETHUSDT',
      from: Date.parse('2021-01-01T00:00:00Z'),
      to: Date.parse('2021-01-03T00:00:00Z'),
    });
  });

  it('usa el uso recibido en los errores', () => {
    expect(() => singleSymbolPeriod({ symbol: 'all', from: '2021-01-01', to: '2021-01-02' }, usage, NOW)).toThrow(/USO-X/);
  });

  it('los mensajes de trend no cambiaron', () => {
    const base = ['--strategy', 'trend', '--trend-variant', 'a'];
    expect(() => parseTrendBacktestArgs([...base, '--symbol', 'all', '--from', '2021-01-01', '--to', '2021-02-01'], NOW)).toThrow(
      /--symbol debe ser un solo par en USDT como BTCUSDT \(all no vale\); recibí "all"\./,
    );
    expect(() => parseTrendBacktestArgs([...base, '--symbol', 'BTCUSDT', '--from', '2021-02-30', '--to', '2021-03-01'], NOW)).toThrow(
      /--from debe ser una fecha AAAA-MM-DD válida \(UTC\); recibí "2021-02-30"\./,
    );
    expect(() => parseTrendBacktestArgs([...base, '--symbol', 'BTCUSDT', '--from', '2021-03-01', '--to', '2021-02-01'], NOW)).toThrow(
      '--from debe ser anterior a --to y a la última vela de 5m.',
    );
  });

  it('en trend, la variante inválida se rechaza antes que el par inválido', () => {
    expect(() => parseTrendBacktestArgs(['--strategy', 'trend', '--trend-variant', 'c', '--symbol', 'all', '--from', '2021-01-01', '--to', '2021-02-01'], NOW)).toThrow(/debe ser a o b/);
  });
});
