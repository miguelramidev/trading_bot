// Prueba los argumentos de `pnpm backtest` (TB-16, parte 7): `parseBacktestArgs` convierte la línea de comandos en un pedido y rechaza,
// con un error que lleva el uso, lo que falta, lo inválido y las combinaciones que no van. El reloj entra por parámetro: sin hora real.
import { describe, expect, it } from 'vitest';
import { defaultBreakoutConfig } from '../config/breakout.js';
import { BACKTEST_USAGE, BacktestArgsError, parseBacktestArgs } from './backtest-args.js';

const DEFAULT_SYMBOLS = ['SOLUSDT', 'BTCUSDT'];
/** 2026-03-10 09:30 UTC: la última vela de 4h cerrada abrió a las 04:00 y cerró a las 08:00. */
const NOW = Date.UTC(2026, 2, 10, 9, 30);
const LAST_CLOSED_4H = Date.UTC(2026, 2, 10, 8, 0);

const valid = ['--strategy', 'dca', '--symbol', 'SOLUSDT', '--from', '2025-01-01', '--to', '2025-06-30'];
/** Igual que `valid` pero con el Grid (necesario para `--grid-range`). */
const validGrid = ['--strategy', 'grid', ...valid.slice(2)];
const parse = (argv: readonly string[], now = NOW) => parseBacktestArgs(argv, DEFAULT_SYMBOLS, now);

function without(flag: string): string[] {
  const i = valid.indexOf(flag);
  return valid.filter((_, index) => index !== i && index !== i + 1);
}

function messageOf(argv: readonly string[]): string {
  try {
    parse(argv);
  } catch (error) {
    expect(error).toBeInstanceOf(BacktestArgsError);
    return (error as Error).message;
  }
  throw new Error('se esperaba un error y no hubo');
}

describe('parseBacktestArgs: pedido válido', () => {
  it('lee estrategia, par y fechas con el modo estudio por defecto', () => {
    const request = parse(valid);
    expect(request).toMatchObject({
      strategies: ['dca'],
      symbols: ['SOLUSDT'],
      mode: 'study',
      capital: 'fixed',
      from: Date.UTC(2025, 0, 1),
    });
    expect(request.dcaTakeProfitPct).toBeUndefined();
    expect(request.gridRangeCandles).toBeUndefined();
  });

  it('hace inclusivo el día de --to: termina a las 00:00 del día siguiente', () => {
    expect(parse(valid).to).toBe(Date.UTC(2025, 5, 30) + 86_400_000);
    expect(parse(valid).to).toBe(Date.UTC(2025, 6, 1));
  });

  it('guarda los argumentos tal como se escribieron para el JSON', () => {
    expect(parse(valid).command).toEqual({ strategy: 'dca', symbol: 'SOLUSDT', from: '2025-01-01', to: '2025-06-30', mode: 'study' });
  });

  it('--strategy all con todo habilitado pide grid, dca y breakout; grid pide solo grid', () => {
    expect(parseBacktestArgs(['--strategy', 'all', ...without('--strategy')], DEFAULT_SYMBOLS, NOW, true, true).strategies).toEqual(['grid', 'dca', 'breakout']);
    expect(parse(['--strategy', 'grid', ...without('--strategy')]).strategies).toEqual(['grid']);
  });

  it('--strategy all deja afuera el Grid pausado y el breakout archivado (por defecto) y los incluye si están habilitados', () => {
    const argv = ['--strategy', 'all', ...without('--strategy')];
    expect(parse(argv).strategies).toEqual(['dca']);
    expect(parseBacktestArgs(argv, DEFAULT_SYMBOLS, NOW, true).strategies).toEqual(['grid', 'dca']);
    expect(parseBacktestArgs(argv, DEFAULT_SYMBOLS, NOW, false, true).strategies).toEqual(['dca', 'breakout']);
    expect(parseBacktestArgs(argv, DEFAULT_SYMBOLS, NOW, false, false).strategies).toEqual(['dca']);
  });

  it('--strategy breakout pide solo el breakout', () => {
    expect(parse(['--strategy', 'breakout', ...without('--strategy')]).strategies).toEqual(['breakout']);
  });

  it('--breakout-timeframe vale en study y en single, con breakout o all', () => {
    const rest = without('--strategy');
    expect(parse(['--strategy', 'breakout', ...rest, '--breakout-timeframe', '1d']).breakoutTimeframe).toBe('1d');
    expect(parseBacktestArgs(['--strategy', 'all', ...rest, '--breakout-timeframe', '4h', '--mode', 'single'], DEFAULT_SYMBOLS, NOW, false, true).breakoutTimeframe).toBe('4h');
    expect(parse(['--strategy', 'breakout', ...rest]).breakoutTimeframe).toBeUndefined();
  });

  it('--breakout-timeframe da error sin breakout o con un valor que no es 4h ni 1d', () => {
    const rest = without('--strategy');
    expect(messageOf(['--strategy', 'dca', ...rest, '--breakout-timeframe', '4h'])).toContain('--breakout-timeframe solo se usa');
    expect(messageOf(['--strategy', 'breakout', ...rest, '--breakout-timeframe', '1h'])).toContain('debe ser 4h o 1d');
  });

  it('--breakout-timeframe: 4h y 1d en study y en single con breakout, y all con el breakout habilitado', () => {
    const rest = without('--strategy');
    for (const mode of [[], ['--mode', 'single']]) {
      for (const tf of ['4h', '1d'] as const) {
        expect(parse(['--strategy', 'breakout', ...rest, ...mode, '--breakout-timeframe', tf]).breakoutTimeframe).toBe(tf);
      }
    }
    expect(parseBacktestArgs(['--strategy', 'all', ...rest, '--breakout-timeframe', '1d'], DEFAULT_SYMBOLS, NOW, false, true).breakoutTimeframe).toBe('1d');
  });

  it('sin --breakout-timeframe la temporalidad de la config es 1d (el 4h se descartó en TB-34)', () => {
    expect(defaultBreakoutConfig.timeframe).toBe('1d');
    expect(parse(['--strategy', 'breakout', ...without('--strategy'), '--mode', 'single']).breakoutTimeframe).toBeUndefined();
  });

  it('--breakout-timeframe da error con grid y con dca, en study y en single', () => {
    for (const strategy of ['grid', 'dca']) {
      for (const mode of [[], ['--mode', 'single']]) {
        expect(messageOf(['--strategy', strategy, ...without('--strategy'), ...mode, '--breakout-timeframe', '4h'])).toContain('--breakout-timeframe solo se usa');
      }
    }
  });

  it.each(['1h', '', '4H', '1D', '15m', '1d ', 'abc'])('--breakout-timeframe rechaza el valor "%s"', (value) => {
    const message = messageOf(['--strategy', 'breakout', ...without('--strategy'), '--breakout-timeframe', value]);
    expect(message).toContain('debe ser 4h o 1d');
    expect(message).toContain(BACKTEST_USAGE);
  });

  it('--breakout-timeframe repetida o sin valor da error', () => {
    const base = ['--strategy', 'breakout', ...without('--strategy')];
    // node:util parseArgs no rechaza la repetición: se queda con el último valor; si el último es inválido, error.
    expect(() => parse([...base, '--breakout-timeframe', '4h', '--breakout-timeframe', '1h'])).toThrow(BacktestArgsError);
    expect(() => parse([...base, '--breakout-timeframe'])).toThrow(BacktestArgsError);
  });

  it('--strategy grid sigue valiendo con el Grid pausado', () => {
    expect(parseBacktestArgs(['--strategy', 'grid', ...without('--strategy')], DEFAULT_SYMBOLS, NOW, false).strategies).toEqual(['grid']);
  });

  it('--grid-range se rechaza si el Grid no está entre las estrategias y se acepta si está', () => {
    const rest = [...without('--strategy'), '--mode', 'single', '--grid-range', '40'];
    expect(messageOf(['--strategy', 'dca', ...rest])).toContain('--grid-range solo se usa');
    expect(messageOf(['--strategy', 'all', ...rest])).toContain('--grid-range solo se usa');
    expect(parseBacktestArgs(['--strategy', 'grid', ...rest], DEFAULT_SYMBOLS, NOW, false).gridRangeCandles).toBe(40);
    expect(parseBacktestArgs(['--strategy', 'all', ...rest], DEFAULT_SYMBOLS, NOW, true).gridRangeCandles).toBe(40);
  });

  it('--symbol all usa los pares por defecto', () => {
    const request = parse(['--symbol', 'all', ...without('--symbol')]);
    expect(request.symbols).toEqual(DEFAULT_SYMBOLS);
  });

  it('--symbol all devuelve una copia: no comparte la lista de pares por defecto', () => {
    const request = parse(['--symbol', 'all', ...without('--symbol')]);
    request.symbols.push('XRPUSDT');
    expect(DEFAULT_SYMBOLS).toEqual(['SOLUSDT', 'BTCUSDT']);
  });

  it('pasa a mayúsculas el par', () => {
    expect(parse(['--symbol', 'solusdt', ...without('--symbol')]).symbols).toEqual(['SOLUSDT']);
  });

  it('en modo single acepta --dca-tp, --grid-range y --capital', () => {
    const request = parse([...validGrid, '--mode', 'single', '--dca-tp', '0.02', '--grid-range', '35', '--capital', 'ladder']);
    expect(request).toMatchObject({ mode: 'single', dcaTakeProfitPct: 0.02, gridRangeCandles: 35, capital: 'ladder' });
    expect(request.command).toEqual({ strategy: 'grid', symbol: 'SOLUSDT', from: '2025-01-01', to: '2025-06-30', mode: 'single', capital: 'ladder' });
  });

  it('en modo single sin opciones extra usa capital fijo y deja el TP y el rango sin definir', () => {
    const request = parse([...valid, '--mode', 'single']);
    expect(request).toMatchObject({ mode: 'single', capital: 'fixed' });
    expect(request.dcaTakeProfitPct).toBeUndefined();
    expect(request.gridRangeCandles).toBeUndefined();
  });

  it('acepta los límites del rango del Grid (30 y 50) y del TP', () => {
    expect(parse([...validGrid, '--mode', 'single', '--grid-range', '30']).gridRangeCandles).toBe(30);
    expect(parse([...validGrid, '--mode', 'single', '--grid-range', '50']).gridRangeCandles).toBe(50);
  });
});

describe('parseBacktestArgs: --to recortado a la última vela de 4h cerrada', () => {
  it('recorta --to si el día pedido incluye velas que todavía no cerraron', () => {
    // Pedir hasta hoy (10 de marzo): el fin exclusivo sería el 11 a las 00:00, pero la última vela cerrada terminó a las 08:00.
    const request = parse(['--strategy', 'dca', '--symbol', 'SOLUSDT', '--from', '2026-01-01', '--to', '2026-03-10']);
    expect(request.to).toBe(LAST_CLOSED_4H);
  });

  it('recorta si --to está en el futuro', () => {
    const request = parse(['--strategy', 'dca', '--symbol', 'SOLUSDT', '--from', '2026-01-01', '--to', '2027-01-01']);
    expect(request.to).toBe(LAST_CLOSED_4H);
  });

  it('no recorta si el día pedido ya terminó', () => {
    const request = parse(['--strategy', 'dca', '--symbol', 'SOLUSDT', '--from', '2026-01-01', '--to', '2026-03-09']);
    expect(request.to).toBe(Date.UTC(2026, 2, 10));
  });

  it('con el reloj justo en el cierre de una vela de 4h, esa vela cuenta como cerrada', () => {
    const request = parse(['--strategy', 'dca', '--symbol', 'SOLUSDT', '--from', '2026-01-01', '--to', '2026-03-10'], Date.UTC(2026, 2, 10, 12, 0));
    expect(request.to).toBe(Date.UTC(2026, 2, 10, 12, 0));
  });

  it('un segundo antes del cierre, la vela todavía no cuenta', () => {
    const request = parse(['--strategy', 'dca', '--symbol', 'SOLUSDT', '--from', '2026-01-01', '--to', '2026-03-10'], Date.UTC(2026, 2, 10, 11, 59, 59));
    expect(request.to).toBe(Date.UTC(2026, 2, 10, 8, 0));
  });

  it('da error si --from es posterior a la última vela cerrada', () => {
    const message = messageOf(['--strategy', 'dca', '--symbol', 'SOLUSDT', '--from', '2026-03-11', '--to', '2026-03-12']);
    expect(message).toContain('--from');
  });
});

describe('parseBacktestArgs: errores', () => {
  it.each(['--strategy', '--symbol', '--from', '--to'])('avisa qué falta cuando no viene %s', (flag) => {
    const message = messageOf(without(flag));
    expect(message).toContain(`Falta ${flag}`);
    expect(message).toContain(BACKTEST_USAGE);
  });

  it('sin ningún argumento falla por la primera obligatoria', () => {
    expect(messageOf([])).toContain('Falta --strategy');
  });

  it('rechaza una estrategia desconocida', () => {
    const message = messageOf(['--strategy', 'scalp', ...without('--strategy')]);
    expect(message).toContain('--strategy');
    expect(message).toContain('scalp');
    expect(message).toContain(BACKTEST_USAGE);
  });

  it('rechaza una estrategia vacía y una con otras mayúsculas', () => {
    expect(() => parse(['--strategy', '', ...without('--strategy')])).toThrow(BacktestArgsError);
    expect(() => parse(['--strategy', 'DCA', ...without('--strategy')])).toThrow(BacktestArgsError);
  });

  it.each(['SOL', 'BTCUSD', 'SOL-USDT', 'USDT', '', 'SOL USDT', 'SOLUSDT; rm -rf /', '../SOLUSDT'])('rechaza el par inválido "%s"', (symbol) => {
    const message = messageOf(['--symbol', symbol, ...without('--symbol')]);
    expect(message).toContain('--symbol');
    expect(message).toContain(BACKTEST_USAGE);
  });

  it.each(['2026-02-30', '2025-13-01', '2025-00-10', '2025-1-1', '01/02/2025', '2025-01-01T00:00:00Z', 'ayer', '', '20250101'])(
    'rechaza la fecha inválida "%s" en --from y en --to',
    (date) => {
      expect(messageOf(['--from', date, ...without('--from')])).toContain('--from');
      expect(messageOf(['--to', date, ...without('--to')])).toContain('--to');
    },
  );

  it('rechaza el 29 de febrero de un año que no es bisiesto y acepta el de uno bisiesto', () => {
    expect(() => parse(['--from', '2025-02-29', ...without('--from')])).toThrow(BacktestArgsError);
    expect(parse(['--from', '2024-02-29', ...without('--from')]).from).toBe(Date.UTC(2024, 1, 29));
  });

  it('rechaza un modo desconocido', () => {
    const message = messageOf([...valid, '--mode', 'full']);
    expect(message).toContain('--mode');
    expect(message).toContain(BACKTEST_USAGE);
  });

  it.each([
    ['--dca-tp', '0.02'],
    ['--dca-orders', '1'],
    ['--grid-range', '40'],
    ['--capital', 'ladder'],
    ['--capital', 'fixed'],
  ])('en modo estudio, %s %s da error y muestra el uso', (flag, value) => {
    const message = messageOf([...valid, flag, value]);
    expect(message).toContain(flag);
    expect(message).toContain('single');
    expect(message).toContain(BACKTEST_USAGE);
  });

  it('en modo estudio explícito también da error, y nombra todas las opciones sobrantes', () => {
    const message = messageOf([...valid, '--mode', 'study', '--dca-tp', '0.02', '--grid-range', '40']);
    expect(message).toContain('--dca-tp');
    expect(message).toContain('--grid-range');
  });

  it.each(['0', '-0.01', '0.5', 'abc', '', 'NaN', 'Infinity', '1e999'])('rechaza --dca-tp inválido "%s"', (value) => {
    const message = messageOf([...valid, '--mode', 'single', '--dca-tp', value]);
    expect(message).toContain('--dca-tp');
    expect(message).toContain(BACKTEST_USAGE);
  });

  it.each(['1', '2', '5'])('en modo single acepta --dca-orders %s y lo deja en el pedido como mínimo = máximo', (value) => {
    expect(parse([...valid, '--mode', 'single', '--dca-orders', value]).dcaOrders).toEqual({ min: Number(value), max: Number(value) });
  });

  it.each([
    ['2-5', 2, 5],
    ['1-2', 1, 2],
    ['1-1', 1, 1],
  ])('en modo single acepta el rango --dca-orders %s', (value, min, max) => {
    expect(parse([...valid, '--mode', 'single', '--dca-orders', value]).dcaOrders).toEqual({ min, max });
  });

  it.each(['0', '0-2', '0-0'])('rechaza --dca-orders "%s": Binance exige al menos una orden DCA', (value) => {
    const message = messageOf([...valid, '--mode', 'single', '--dca-orders', value]);
    expect(message).toContain('Binance exige al menos una orden DCA');
    expect(message).toContain(BACKTEST_USAGE);
  });

  it.each(['3-2', '1-6', '1-', '-2', '2-5-1', 'a-b'])('rechaza el rango --dca-orders inválido "%s"', (value) => {
    expect(messageOf([...valid, '--mode', 'single', '--dca-orders', value])).toContain('--dca-orders');
  });

  it('acepta --dca-min-stop y --daily-filter en single, y la base de la hipótesis completa', () => {
    const request = parse([...valid, '--mode', 'single', '--dca-tp', '0.03', '--dca-orders', '2-5', '--dca-min-stop', '0', '--daily-filter', 'off']);
    expect(request).toMatchObject({ dcaTakeProfitPct: 0.03, dcaOrders: { min: 2, max: 5 }, dcaMinStopPct: 0, dailyTrendFilter: false });
    expect(parse([...valid, '--mode', 'single', '--daily-filter', 'on']).dailyTrendFilter).toBe(true);
  });

  it('sin --dca-min-stop ni --daily-filter el pedido no los trae (vale la config)', () => {
    const request = parse([...valid, '--mode', 'single']);
    expect(request.dcaMinStopPct).toBeUndefined();
    expect(request.dailyTrendFilter).toBeUndefined();
  });

  it.each(['-0.01', '0.21', 'abc', ''])('rechaza --dca-min-stop inválido "%s"', (value) => {
    expect(messageOf([...valid, '--mode', 'single', '--dca-min-stop', value])).toContain('--dca-min-stop');
  });

  it.each(['yes', 'ON', ''])('rechaza --daily-filter distinto de on u off "%s"', (value) => {
    expect(messageOf([...valid, '--mode', 'single', '--daily-filter', value])).toContain('--daily-filter');
  });

  it.each([['--dca-min-stop', '0.03'], ['--daily-filter', 'off']])('%s se rechaza en modo estudio y sin DCA', (flag, value) => {
    expect(messageOf([...valid, flag, value])).toContain('single');
    expect(messageOf([...validGrid, '--mode', 'single', flag, value])).toContain(`${flag} solo se usa si el DCA`);
  });

  it('sin --dca-orders el pedido no lo trae (el asesor elige con los valores de la config)', () => {
    expect(parse([...valid, '--mode', 'single']).dcaOrders).toBeUndefined();
  });

  it.each(['-1', '6', '1.5', 'abc', '', 'NaN', 'Infinity'])('rechaza --dca-orders inválido "%s"', (value) => {
    const message = messageOf([...valid, '--mode', 'single', '--dca-orders', value]);
    expect(message).toContain('--dca-orders');
    expect(message).toContain(BACKTEST_USAGE);
  });

  it('--dca-orders se rechaza si el DCA no está entre las estrategias y se acepta con all', () => {
    const rest = [...without('--strategy'), '--mode', 'single', '--dca-orders', '1'];
    expect(messageOf(['--strategy', 'grid', ...rest])).toContain('--dca-orders solo se usa');
    expect(parse(['--strategy', 'all', ...rest]).dcaOrders).toEqual({ min: 1, max: 1 });
  });

  it.each(['29', '51', '40.5', '0', '-30', 'abc', '', 'NaN'])('rechaza --grid-range fuera de rango o no entero "%s"', (value) => {
    const message = messageOf([...validGrid, '--mode', 'single', '--grid-range', value]);
    expect(message).toContain('--grid-range');
    expect(message).toContain(BACKTEST_USAGE);
  });

  it('rechaza un --capital desconocido', () => {
    const message = messageOf([...valid, '--mode', 'single', '--capital', 'infinite']);
    expect(message).toContain('--capital');
    expect(message).toContain(BACKTEST_USAGE);
  });

  it('rechaza from igual o posterior a to', () => {
    const message = messageOf(['--strategy', 'dca', '--symbol', 'SOLUSDT', '--from', '2025-06-30', '--to', '2025-06-29']);
    expect(message).toContain('--from');
  });

  it('acepta from igual a to (un solo día inclusivo)', () => {
    const request = parse(['--strategy', 'dca', '--symbol', 'SOLUSDT', '--from', '2025-06-30', '--to', '2025-06-30']);
    expect(request.to - request.from).toBe(86_400_000);
  });

  it('rechaza una opción desconocida con el uso', () => {
    const message = messageOf([...valid, '--leverage', '10']);
    expect(message).toContain('--leverage');
    expect(message).toContain(BACKTEST_USAGE);
  });

  it('rechaza argumentos sueltos sin opción', () => {
    expect(() => parse([...valid, 'extra'])).toThrow(BacktestArgsError);
  });

  it('rechaza una opción sin valor', () => {
    expect(() => parse(['--strategy'])).toThrow(BacktestArgsError);
    expect(() => parse([...valid, '--mode'])).toThrow(BacktestArgsError);
  });

  it('el uso nombra todas las opciones', () => {
    for (const flag of ['--strategy', '--symbol', '--from', '--to', '--mode', '--dca-tp', '--dca-orders', '--dca-min-stop', '--daily-filter', '--grid-range', '--capital', '--breakout-timeframe']) {
      expect(BACKTEST_USAGE).toContain(flag);
    }
  });
});
