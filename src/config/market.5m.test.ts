// Prueba que `5m` (solo histórico de candles:sync, TB-41) no entra en la configuración del modo en vivo ni del papel,
// y que el valor por defecto de market.intervals no cambió. Sin red.
import { describe, expect, it } from 'vitest';
import { createFakeExchange } from '../../tests/helpers/fake-exchange.js';
import { createMarketFeed } from '../market/feed.js';
import { defaultMarketConfig, parseMarketConfig } from './market.js';

describe('market.intervals y 5m', () => {
  it.each([[['5m']], [['1h', '5m']], [['5m', '1h', '4h', '1d']]])('rechaza %j y nombra intervals', (intervals) => {
    expect(() => parseMarketConfig({ intervals })).toThrow(/Configuración de mercado inválida[\s\S]*intervals/);
  });

  it('el valor por defecto sigue siendo 1h, 4h y 1d', () => {
    expect(defaultMarketConfig.intervals).toEqual(['1h', '4h', '1d']);
    expect(parseMarketConfig({}).intervals).toEqual(['1h', '4h', '1d']);
  });

  it('las otras temporalidades siguen aceptadas, incluida 15m', () => {
    expect(parseMarketConfig({ intervals: ['15m', '1h', '4h', '1d'] }).intervals).toEqual(['15m', '1h', '4h', '1d']);
  });

  it('el feed con la configuración por defecto nunca se suscribe a 5m', async () => {
    const exchange = createFakeExchange();
    const logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const feed = createMarketFeed({
      adapter: exchange,
      config: parseMarketConfig({ symbols: ['SOLUSDT'], historyCandles: 5 }),
      logger: logger as never,
      random: () => 1,
    });
    try {
      await feed.start();
      const intervals = exchange.subscribed.flat().map((k) => k.interval);
      expect(intervals.sort()).toEqual(['1d', '1h', '4h']);
      expect(exchange.klinesCalls.every((c) => c.interval !== '5m')).toBe(true);
    } finally {
      await feed.stop();
    }
  });
});
