// Tests de parseCandlesSyncArgs: valores por defecto, --to como día inclusivo topado al reloj, repetidos y errores de argumentos.
import { describe, expect, it } from 'vitest';
import { CANDLES_SYNC_USAGE, CandlesSyncArgsError, FUNDING_SYNC_USAGE, parseCandlesSyncArgs } from './candles-sync-args.js';

const defaults = { symbols: ['SOLUSDT', 'BTCUSDT'], intervals: ['1h', '4h'] } as const;
const NOW = Date.UTC(2026, 11, 9, 12, 30);

function parse(...argv: string[]) {
  return parseCandlesSyncArgs(argv, defaults, NOW);
}

describe('parseCandlesSyncArgs: valores válidos', () => {
  it('usa los pares y temporalidades por defecto y llega hasta ahora sin --to', () => {
    expect(parse('--from', '2026-12-01')).toEqual({
      symbols: ['SOLUSDT', 'BTCUSDT'],
      intervals: ['1h', '4h'],
      from: Date.UTC(2026, 11, 1),
      to: NOW,
    });
  });

  it('--to es un día inclusivo: llega hasta las 23:59:59.999 UTC', () => {
    expect(parse('--from', '2026-12-01', '--to', '2026-12-03').to).toBe(Date.UTC(2026, 11, 3, 23, 59, 59, 999));
  });

  it('--to igual a --from cubre ese día entero', () => {
    const request = parse('--from', '2026-12-01', '--to', '2026-12-01');
    expect(request.to - request.from).toBe(24 * 60 * 60 * 1000 - 1);
  });

  it('--to de hoy o del futuro se topa al ahora', () => {
    expect(parse('--from', '2026-12-01', '--to', '2026-12-09').to).toBe(NOW);
    expect(parse('--from', '2026-12-01', '--to', '2030-01-01').to).toBe(NOW);
  });

  it('acepta una fecha bisiesta real', () => {
    expect(parse('--from', '2024-02-29').from).toBe(Date.UTC(2024, 1, 29));
  });

  it('pasa los símbolos a mayúsculas y los repetidos se juntan sin duplicar', () => {
    const request = parse('--from', '2026-12-01', '--symbol', 'solusdt', '--symbol', 'ethUSDT', '--symbol', 'SOLUSDT');
    expect(request.symbols).toEqual(['SOLUSDT', 'ETHUSDT']);
  });

  it('acepta varias temporalidades y quita las repetidas', () => {
    const request = parse('--from', '2026-12-01', '--interval', '15m', '--interval', '4h', '--interval', '15m');
    expect(request.intervals).toEqual(['15m', '4h']);
  });

  it('acepta la temporalidad diaria (1d)', () => {
    expect(parse('--from', '2026-12-01', '--interval', '1d').intervals).toEqual(['1d']);
  });

  it('acepta la temporalidad de 5 minutos (5m), sola o junto a otras', () => {
    expect(parse('--from', '2026-12-01', '--interval', '5m').intervals).toEqual(['5m']);
    expect(parse('--from', '2026-12-01', '--interval', '5m', '--interval', '1d', '--interval', '5m').intervals).toEqual(['5m', '1d']);
  });

  it('acepta BTCUSDT aunque no esté en los pares por defecto, con 5m', () => {
    const request = parse('--from', '2020-07-01', '--symbol', 'BTCUSDT', '--interval', '5m');
    expect(request).toEqual({ symbols: ['BTCUSDT'], intervals: ['5m'], from: Date.UTC(2020, 6, 1), to: NOW });
  });

  it('el uso de candles:sync lista 5m entre las temporalidades', () => {
    expect(CANDLES_SYNC_USAGE).toContain('--interval <5m|15m|1h|4h|1d>');
  });

  it('acepta símbolos con números como 1000PEPEUSDT', () => {
    expect(parse('--from', '2026-12-01', '--symbol', '1000pepeusdt').symbols).toEqual(['1000PEPEUSDT']);
  });
});

describe('parseCandlesSyncArgs: errores', () => {
  function expectError(argv: string[], message: RegExp) {
    expect(() => parse(...argv)).toThrow(CandlesSyncArgsError);
    expect(() => parse(...argv)).toThrow(message);
  }

  it('falla sin --from y muestra el uso', () => {
    expectError([], /Falta --from[\s\S]*Uso: pnpm candles:sync/);
    expectError(['--to', '2026-12-01'], /Falta --from/);
  });

  it.each(['2026-2-3', '2026/12/01', '01-12-2026', '20261201', '2026-12-01T00:00:00Z', 'ayer', '', '2026-12-01 '])(
    'rechaza la fecha mal escrita "%s"',
    (text) => {
      expectError(['--from', text], /--from debe ser una fecha AAAA-MM-DD válida/);
    },
  );

  it.each(['2026-02-30', '2026-13-01', '2026-00-10', '2025-02-29', '2026-04-31'])('rechaza la fecha que no existe %s', (text) => {
    expectError(['--from', text], /AAAA-MM-DD válida/);
  });

  it('rechaza una fecha mala en --to nombrando la opción', () => {
    expectError(['--from', '2026-12-01', '--to', '2026-02-30'], /--to debe ser una fecha/);
  });

  it('rechaza from igual o posterior a to', () => {
    expectError(['--from', '2026-12-10'], /--from debe ser anterior/);
    expectError(['--from', '2026-12-09', '--to', '2026-12-08'], /--from debe ser anterior/);
    expectError(['--from', '2027-01-01', '--to', '2027-02-01'], /--from debe ser anterior/);
  });

  it.each(['3m', '1w', '1H', '5M', '', '60'])('rechaza la temporalidad "%s"', (text) => {
    expectError(['--from', '2026-12-01', '--interval', text], /--interval debe ser uno de 5m, 15m, 1h, 4h, 1d/);
  });

  it.each(['USDT', 'SOLUSD', 'SOL/USDT', 'SOL-USDT', 'SOL USDT', '', 'sol_usdt', 'SOLUSDT;DROP', 'SOLÑUSDT'])(
    'rechaza el símbolo inválido "%s"',
    (text) => {
      expectError(['--from', '2026-12-01', '--symbol', text], /--symbol debe ser un par en USDT/);
    },
  );

  describe('earliestFrom', () => {
    const limited = (...argv: string[]) => parseCandlesSyncArgs(argv, { ...defaults, earliestFrom: '2019-09-01' }, NOW);

    it.each(['0000-01-01', '2019-08-31', '1999-12-31'])('rechaza --from %s, anterior al mínimo', (text) => {
      expect(() => limited('--from', text)).toThrow(CandlesSyncArgsError);
      expect(() => limited('--from', text)).toThrow(/--from no puede ser anterior a 2019-09-01/);
    });

    it('acepta --from igual al mínimo y uno posterior', () => {
      expect(limited('--from', '2019-09-01').from).toBe(Date.UTC(2019, 8, 1));
      expect(limited('--from', '2019-09-02').from).toBe(Date.UTC(2019, 8, 2));
    });

    it('sin earliestFrom en los defaults no limita', () => {
      expect(parse('--from', '2000-01-01').from).toBe(Date.UTC(2000, 0, 1));
    });

    it('una fecha mal escrita sigue dando el error de formato, no el del mínimo', () => {
      expect(() => limited('--from', '2019-02-30')).toThrow(/AAAA-MM-DD válida/);
    });
  });

  it('rechaza una opción desconocida', () => {
    expectError(['--from', '2026-12-01', '--foo', 'x'], /foo/);
  });

  it('rechaza un argumento posicional', () => {
    expectError(['--from', '2026-12-01', 'SOLUSDT'], /Uso: pnpm candles:sync/);
  });

  it('rechaza una opción sin valor', () => {
    expectError(['--from'], /Uso: pnpm candles:sync/);
  });
});

describe('parseCandlesSyncArgs: modo funding (allowInterval: false)', () => {
  const funding = (...argv: string[]) => parseCandlesSyncArgs(argv, defaults, NOW, { allowInterval: false });

  it('rechaza --interval con el uso de funding:sync', () => {
    expect(() => funding('--from', '2026-12-01', '--interval', '1h')).toThrow(CandlesSyncArgsError);
    expect(() => funding('--from', '2026-12-01', '--interval', '1h')).toThrow(/--interval/);
    expect(() => funding('--from', '2026-12-01', '--interval', '1h')).toThrow(FUNDING_SYNC_USAGE);
  });

  it('rechaza --interval aunque su valor sea inválido, sin confundirlo con el error de temporalidad', () => {
    expect(() => funding('--from', '2026-12-01', '--interval', '2h')).toThrow(/Opción desconocida: --interval/);
  });

  it('sin --from muestra el uso de funding, no el de velas', () => {
    expect(() => funding()).toThrow(FUNDING_SYNC_USAGE);
    expect(() => funding()).not.toThrow(/--interval/);
  });

  it('el uso de funding no menciona --interval', () => {
    expect(FUNDING_SYNC_USAGE).toContain('pnpm funding:sync');
    expect(FUNDING_SYNC_USAGE).not.toContain('--interval');
  });

  it('sigue aceptando --from, --to y --symbol', () => {
    const request = funding('--from', '2026-12-01', '--to', '2026-12-03', '--symbol', 'ethusdt');
    expect(request.symbols).toEqual(['ETHUSDT']);
    expect(request.from).toBe(Date.UTC(2026, 11, 1));
    expect(request.to).toBe(Date.UTC(2026, 11, 3, 23, 59, 59, 999));
  });

  it('funding:sync acepta BTCUSDT', () => {
    expect(funding('--from', '2020-12-31', '--symbol', 'BTCUSDT').symbols).toEqual(['BTCUSDT']);
  });

  it('por defecto (sin opciones) sigue aceptando --interval', () => {
    expect(parse('--from', '2026-12-01', '--interval', '4h').intervals).toEqual(['4h']);
    expect(parseCandlesSyncArgs(['--from', '2026-12-01', '--interval', '4h'], defaults, NOW, {}).intervals).toEqual(['4h']);
  });
});
