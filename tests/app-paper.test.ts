// Prueba `startApp` con `paper` (TB-35): arma el feed, los datos en vivo y el runner, evalúa el cierre de la primera hora de la corrida
// y, si falla la historia, cierra el feed y rechaza. Adaptador falso, sin red ni base.
import { Writable } from 'node:stream';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startApp, type App } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { parseMarketConfig } from '../src/config/market.js';
import { defaultPaperConfig } from '../src/config/paper.js';
import { INTERVAL_MS, type ExchangeAdapter, type SeriesKey } from '../src/exchange/types.js';
import { buildPaperRun } from '../src/tracking/paper-runner.js';
import { createFakeExchange, makeCandle, makeCandles } from './helpers/fake-exchange.js';

const H = INTERVAL_MS['1h'];
const T0 = Date.UTC(2025, 11, 1);
const RUN_START = T0 + 5 * H;
const SYMBOL = 'SOLUSDT';
const key = (interval: SeriesKey['interval']): SeriesKey => ({ symbol: SYMBOL, interval });
const config = parseMarketConfig({ symbols: [SYMBOL], intervals: ['1h', '4h', '1d'], historyCandles: 5 });
const env = parseEnv({ DATABASE_URL: 'postgres://trading:trading@localhost:5432/trading_bot' });

function captureLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  return { logger: pino({ level: 'info' }, stream), records: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>) };
}

function seeded() {
  const exchange = createFakeExchange();
  exchange.setRest(key('1h'), makeCandles(key('1h'), T0, 5));
  exchange.setRest(key('4h'), makeCandles(key('4h'), T0 - 8 * H, 3));
  exchange.setRest(key('1d'), makeCandles(key('1d'), T0 - 2 * INTERVAL_MS['1d'], 2));
  return exchange;
}

let app: App | null = null;
afterEach(async () => {
  await app?.stop();
  app = null;
});

describe('startApp con modo papel', () => {
  it('registra paper_run_ready y evalúa el primer cierre de la corrida con velas de las tres temporalidades', async () => {
    const { logger, records } = captureLogger();
    const exchange = seeded();
    const paper = { run: buildPaperRun(RUN_START, [SYMBOL]), config: { ...defaultPaperConfig, closeBarrierMs: 20 } };
    app = await startApp({ env, logger, adapter: exchange, config, paper });
    expect(records().find((r) => r.msg === 'paper_run_ready')).toMatchObject({ symbols: [SYMBOL], strategies: ['dca'] });
    exchange.fire(makeCandle(key('1h'), RUN_START));
    await vi.waitFor(() => expect(records().some((r) => r.msg === 'paper_replay')).toBe(true), { timeout: 2_000 });
    expect(records().some((r) => r.msg === 'paper_replay_failed')).toBe(false);
  });

  it('si falla la historia del modo papel, registra paper_start_failed, cierra el feed y rechaza', async () => {
    const { logger, records } = captureLogger();
    const exchange = seeded();
    const adapter: ExchangeAdapter = { ...exchange, getFundingRateHistory: () => Promise.reject(new Error('funding caído')) };
    const paper = { run: buildPaperRun(RUN_START, [SYMBOL]), config: defaultPaperConfig };
    await expect(startApp({ env, logger, adapter, config, paper })).rejects.toThrow('funding caído');
    expect(records().some((r) => r.msg === 'paper_start_failed')).toBe(true);
    expect(exchange.closed).toBe(true);
  });
});
