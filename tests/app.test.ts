// Prueba startApp en el mismo proceso con el adaptador falso: market_ready, candle_closed, secretos fuera del log,
// LOG_LEVEL=error y fallo de arranque. Sin red.
import { Writable } from 'node:stream';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { startApp, type App } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { parseMarketConfig } from '../src/config/market.js';
import { INTERVAL_MS, type SeriesKey } from '../src/exchange/types.js';
import { createFakeExchange, makeCandle, makeCandles } from './helpers/fake-exchange.js';

const key: SeriesKey = { symbol: 'SOLUSDT', interval: '1h' };
const T0 = Date.UTC(2025, 11, 1);
const config = parseMarketConfig({ symbols: ['SOLUSDT'], intervals: ['1h'], historyCandles: 5 });

/** Logger de Pino que guarda cada línea JSON en memoria. */
function captureLogger(level: string) {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  const logger = pino({ level }, stream);
  const records = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { logger, lines, records };
}

let app: App | null = null;
afterEach(async () => {
  await app?.stop();
  app = null;
});

function validEnv(extra: Record<string, string> = {}) {
  return parseEnv({ DATABASE_URL: 'postgres://trading:trading@localhost:5432/trading_bot', ...extra });
}

describe('startApp', () => {
  it('con entorno válido registra el entorno y market_ready, y no imprime la contraseña de la base', async () => {
    const { logger, lines, records } = captureLogger('info');
    const exchange = createFakeExchange();
    exchange.setRest(key, makeCandles(key, T0, 5));
    const env = parseEnv({ DATABASE_URL: 'postgres://u:clave-super-secreta@localhost:5432/db' });
    app = await startApp({ env, logger, adapter: exchange, config });
    const messages = records().map((r) => r.msg);
    expect(messages).toContain('market_ready');
    expect(records()[0]).toMatchObject({ level: 30, nodeEnv: 'development' });
    expect(lines.join('')).not.toContain('clave-super-secreta');
  });

  it('registra candle_closed (info) con par, temporalidad, openTime ISO, cierre y source', async () => {
    const { logger, records } = captureLogger('info');
    const exchange = createFakeExchange();
    exchange.setRest(key, makeCandles(key, T0, 5));
    app = await startApp({ env: validEnv(), logger, adapter: exchange, config });
    const openTime = T0 + 5 * INTERVAL_MS['1h'];
    exchange.fire(makeCandle(key, openTime, 123.4));
    const closed = records().filter((r) => r.msg === 'candle_closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({
      level: 30,
      symbol: 'SOLUSDT',
      interval: '1h',
      openTime: new Date(openTime).toISOString(),
      close: 123.4,
      source: 'ws',
    });
  });

  it('con LOG_LEVEL=error no escribe logs info', async () => {
    const { logger, lines } = captureLogger('error');
    const exchange = createFakeExchange();
    exchange.setRest(key, makeCandles(key, T0, 5));
    app = await startApp({ env: validEnv({ LOG_LEVEL: 'error' }), logger, adapter: exchange, config });
    exchange.fire(makeCandle(key, T0 + 5 * INTERVAL_MS['1h']));
    expect(lines).toEqual([]);
  });

  it('si el arranque del mercado falla, rechaza y registra market_start_failed', async () => {
    const { logger, records } = captureLogger('info');
    const exchange = createFakeExchange();
    exchange.failKlines(1);
    await expect(startApp({ env: validEnv(), logger, adapter: exchange, config })).rejects.toThrow();
    expect(records().some((r) => r.msg === 'market_start_failed' && r.level === 50)).toBe(true);
  });

  it('stop() cierra la suscripción', async () => {
    const { logger } = captureLogger('info');
    const exchange = createFakeExchange();
    exchange.setRest(key, makeCandles(key, T0, 5));
    const running = await startApp({ env: validEnv(), logger, adapter: exchange, config });
    await running.stop();
    expect(exchange.closed).toBe(true);
  });
});
