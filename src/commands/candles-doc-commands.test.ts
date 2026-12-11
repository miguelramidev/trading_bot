// Comprueba que los comandos de BTCUSDT de docs/candles.md (TB-40/TB-41) son válidos para los parsers reales de candles:sync y
// funding:sync, con los mismos valores por defecto que usan los comandos. Solo lee el documento; sin red.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultCandleCacheConfig } from '../config/candle-cache.js';
import { defaultMarketConfig } from '../config/market.js';
import { parseCandlesSyncArgs } from './candles-sync-args.js';

const doc = readFileSync(new URL('../../docs/candles.md', import.meta.url), 'utf8');
const NOW = Date.UTC(2026, 11, 9);
const lines = doc.split('\n').map((l) => l.trim());
const btc = lines.filter((l) => /^pnpm (candles|funding):sync .*BTCUSDT/.test(l));

describe('comandos de BTCUSDT de docs/candles.md', () => {
  it('están los cinco comandos (4 de velas y 1 de funding)', () => {
    expect(btc.filter((l) => l.startsWith('pnpm candles:sync'))).toHaveLength(4);
    expect(btc.filter((l) => l.startsWith('pnpm funding:sync'))).toHaveLength(1);
  });

  it('cada uno se acepta con sus flags y pide BTCUSDT desde la fecha escrita', () => {
    const expected = new Map([
      ['5m', '2020-07-01'],
      ['15m', '2020-07-01'],
      ['1h', '2020-06-01'],
      ['1d', '2020-01-01'],
    ]);
    const seen = new Set<string>();
    for (const line of btc) {
      const argv = line.split(/\s+/).slice(2);
      const isFunding = line.startsWith('pnpm funding:sync');
      const request = parseCandlesSyncArgs(
        argv,
        { symbols: defaultMarketConfig.symbols, intervals: isFunding ? [] : defaultMarketConfig.intervals, earliestFrom: defaultCandleCacheConfig.earliestFrom },
        NOW,
        { allowInterval: !isFunding },
      );
      expect(request.symbols).toEqual(['BTCUSDT']);
      if (isFunding) {
        expect(request.from).toBe(Date.parse('2020-12-31T00:00:00Z'));
      } else {
        const [interval] = request.intervals;
        expect(request.intervals).toHaveLength(1);
        expect(request.from).toBe(Date.parse(`${expected.get(interval ?? '') ?? 'x'}T00:00:00Z`));
        seen.add(interval ?? '');
      }
    }
    expect([...seen].sort()).toEqual(['15m', '1d', '1h', '5m']);
  });
});
