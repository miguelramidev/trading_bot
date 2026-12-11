// Prueba que el cliente REST pide velas de 5m al SDK con el intervalo INTERVAL_5m (TB-41). Cliente del SDK falso; sin red.
import { DerivativesTradingUsdsFuturesRestAPI } from '@binance/derivatives-trading-usds-futures';
import { describe, expect, it, vi } from 'vitest';
import { defaultMarketConfig } from '../config/market.js';
import { createBinanceRest, type BinanceReadClient } from './rest.js';
import type { Interval } from './types.js';

const NOW = Date.UTC(2025, 11, 1, 1);
const T0 = Date.UTC(2025, 11, 1);
const row = (openTime: number) => [openTime, '100', '101', '99', '100.5', '10', openTime + 299_999, '1000', 5, '5', '500', '0'];

function makeRest(klineCandlestickData: ReturnType<typeof vi.fn>) {
  return createBinanceRest({
    client: { klineCandlestickData } as unknown as BinanceReadClient,
    clock: { now: () => NOW, sync: () => Promise.resolve(0), offsetMs: 0, measured: true },
    gate: { acquire: () => Promise.resolve(), update: vi.fn(), ban: vi.fn(), setLimit: vi.fn() },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    config: { ...defaultMarketConfig, restMaxRetries: 0 },
    sleep: () => Promise.resolve(),
    random: () => 1,
  });
}

describe('getKlines con 5m', () => {
  it('pide al SDK el intervalo INTERVAL_5m y devuelve velas de 5m', async () => {
    const klineCandlestickData = vi.fn(() =>
      Promise.resolve({ data: () => Promise.resolve([row(T0), row(T0 + 300_000)]), status: 200, headers: {}, rateLimits: [] }),
    );
    const candles = await makeRest(klineCandlestickData).getKlines('BTCUSDT', '5m', { startTime: T0, limit: 1000 });
    expect(klineCandlestickData).toHaveBeenCalledTimes(1);
    expect(klineCandlestickData).toHaveBeenCalledWith({ symbol: 'BTCUSDT', interval: '5m', startTime: T0, limit: 1000 });
    expect(DerivativesTradingUsdsFuturesRestAPI.KlineCandlestickDataIntervalEnum.INTERVAL_5m).toBe('5m');
    expect(candles.map((c) => [c.interval, c.openTime, c.closeTime])).toEqual([
      ['5m', T0, T0 + 299_999],
      ['5m', T0 + 300_000, T0 + 599_999],
    ]);
  });

  it('cada intervalo se pide al SDK con su propio texto', async () => {
    const expected: Record<Interval, string> = { '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1d' };
    for (const [interval, text] of Object.entries(expected) as [Interval, string][]) {
      const klineCandlestickData = vi.fn(() => Promise.resolve({ data: () => Promise.resolve([]), status: 200, headers: {}, rateLimits: [] }));
      await makeRest(klineCandlestickData).getKlines('BTCUSDT', interval, { limit: 1 });
      expect(klineCandlestickData).toHaveBeenCalledWith(expect.objectContaining({ interval: text }));
    }
  });
});
