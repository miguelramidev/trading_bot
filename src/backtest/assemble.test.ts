// Prueba `historyRange` y el reexport de `data.ts` (TB-35): una sola fórmula de historia para la caché y la carga en vivo.
import { describe, expect, it } from 'vitest';
import { INTERVAL_MS } from '../exchange/types.js';
import { assembleSymbolData, FUNDING_LOOKBACK_MS, historyRange } from './assemble.js';
import * as data from './data.js';

describe('historyRange', () => {
  it('1h y 4h desde from − historyCandles velas de 4h, 1d desde from − historyDays días y funding desde from − 24 h', () => {
    const from = Date.UTC(2026, 0, 10);
    const to = Date.UTC(2026, 0, 20);
    expect(historyRange(from, to, 1000, 60)).toEqual({
      candlesFrom: from - 1000 * INTERVAL_MS['4h'],
      candles1dFrom: from - 60 * INTERVAL_MS['1d'],
      fundingFrom: from - 24 * 3_600_000,
      last: to - 1,
    });
    expect(FUNDING_LOOKBACK_MS).toBe(24 * 3_600_000);
  });
});

describe('data.ts reexporta el armado', () => {
  it('assembleSymbolData e historyRange son los mismos', () => {
    expect(data.assembleSymbolData).toBe(assembleSymbolData);
    expect(data.historyRange).toBe(historyRange);
  });
});
