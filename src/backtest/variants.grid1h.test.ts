// Prueba el registro de variantes del grid de 1h (TB-44): línea propia `grid1h`, conteo aparte de trend y grid, y líneas viejas válidas.
import { describe, expect, it } from 'vitest';
import { countVariants, gridHourlyVariantRecordOf, parseVariantLines, trendVariantRecordOf, variantLine } from './variants.js';

const at = Date.UTC(2026, 11, 11, 12);
const run = { symbol: 'BTCUSDT', from: '2021-01-01', to: '2026-12-01' };
const w24 = gridHourlyVariantRecordOf({ ...run, windowHours: 24 }, at);
const w48 = gridHourlyVariantRecordOf({ ...run, windowHours: 48 }, at);
const old = '{"at":"2026-01-01T00:00:00.000Z","strategies":["dca"],"mode":"single","symbols":["SOLUSDT"],"from":"2021-01-01","to":"2021-06-01","tried":{"dca":1},"params":{}}';
const oldTrend = variantLine(trendVariantRecordOf({ ...run, stop: 'atr' }, at));

describe('gridHourlyVariantRecordOf', () => {
  it('una línea con strategies [grid1h], una variante y la ventana en los parámetros', () => {
    expect(w24).toEqual({
      at: '2026-12-11T12:00:00.000Z',
      strategies: ['grid1h'],
      mode: 'single',
      symbols: ['BTCUSDT'],
      from: '2021-01-01',
      to: '2026-12-01',
      tried: { grid1h: 1 },
      params: { gridWindowHours: 24, capital: 'compound' },
    });
    expect(w48.params).toMatchObject({ gridWindowHours: 48 });
  });

  it('pasa parseVariantLines, ida y vuelta', () => {
    expect(parseVariantLines(variantLine(w48))).toEqual([w48]);
  });

  it('las líneas viejas (dca, trend) siguen siendo válidas junto a la nueva', () => {
    expect(parseVariantLines([old, oldTrend, variantLine(w24)].join('\n'))).toHaveLength(3);
  });
});

describe('countVariants con grid1h', () => {
  const records = parseVariantLines([old, oldTrend, variantLine(w24), variantLine(w48)].join('\n'));
  const q = { from: '2021-03-01', to: '2021-04-01' };

  it('24 y 48 sobre el mismo período suman 2', () => {
    expect(countVariants(records, { strategies: ['grid1h'], ...q })).toEqual({ grid: 0, dca: 0, grid1h: 2 });
  });

  it('no cuenta trend ni grid, y pedir trend o grid no cuenta grid1h', () => {
    const c = countVariants(records, { strategies: ['grid1h'], ...q });
    expect(c.trend).toBeUndefined();
    expect(c.grid).toBe(0);
    expect(countVariants(records, { strategies: ['trend'], ...q })).toEqual({ grid: 0, dca: 0, trend: 1 });
    expect(countVariants(records, { strategies: ['grid'], ...q })).toEqual({ grid: 0, dca: 0 });
  });

  it('un período que no se superpone no cuenta', () => {
    expect(countVariants(records, { strategies: ['grid1h'], from: '2027-01-01', to: '2027-02-01' }).grid1h).toBe(0);
  });

  it('una corrida repetida de la misma ventana cuenta otra variante', () => {
    const twice = parseVariantLines([variantLine(w24), variantLine(w24)].join('\n'));
    expect(countVariants(twice, { strategies: ['grid1h'], ...q }).grid1h).toBe(2);
  });
});
