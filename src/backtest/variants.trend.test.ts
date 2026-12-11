// Prueba el registro de variantes de la tendencia de 1h (TB-43): línea propia `trend`, conteo aparte de grid, dca y breakout, y líneas viejas válidas.
import { describe, expect, it } from 'vitest';
import { countVariants, parseVariantLines, trendVariantRecordOf, variantLine } from './variants.js';

const at = Date.UTC(2026, 11, 11, 12);
const a = trendVariantRecordOf({ symbol: 'BTCUSDT', from: '2021-01-01', to: '2026-12-01', stop: 'atr' }, at);
const b = trendVariantRecordOf({ symbol: 'BTCUSDT', from: '2021-01-01', to: '2026-12-01', stop: 'swing' }, at);
const old = '{"at":"2026-01-01T00:00:00.000Z","strategies":["dca"],"mode":"single","symbols":["SOLUSDT"],"from":"2021-01-01","to":"2021-06-01","tried":{"dca":1},"params":{}}';

describe('trendVariantRecordOf', () => {
  it('una línea con strategies [trend], una variante y el stop en los parámetros', () => {
    expect(a).toEqual({
      at: '2026-12-11T12:00:00.000Z',
      strategies: ['trend'],
      mode: 'single',
      symbols: ['BTCUSDT'],
      from: '2021-01-01',
      to: '2026-12-01',
      tried: { trend: 1 },
      params: { trendStop: 'atr', capital: 'compound' },
    });
    expect(b.params).toMatchObject({ trendStop: 'swing' });
  });

  it('la línea se lee de vuelta junto con las líneas viejas', () => {
    const records = parseVariantLines([old, variantLine(a)].join('\n'));
    expect(records).toHaveLength(2);
  });
});

describe('countVariants con trend', () => {
  const records = parseVariantLines([old, variantLine(a), variantLine(b)].join('\n'));

  it('A y B sobre el mismo período cuentan 2, sin mezclarse con dca', () => {
    expect(countVariants(records, { strategies: ['trend'], from: '2021-03-01', to: '2021-04-01' })).toEqual({ grid: 0, dca: 0, trend: 2 });
    expect(countVariants(records, { strategies: ['dca'], from: '2021-03-01', to: '2021-04-01' })).toEqual({ grid: 0, dca: 1 });
  });

  it('un período que no se superpone no cuenta', () => {
    expect(countVariants(records, { strategies: ['trend'], from: '2027-01-01', to: '2027-02-01' }).trend).toBe(0);
  });
});
