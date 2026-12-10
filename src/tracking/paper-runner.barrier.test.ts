// Tests de la barrera del cierre en el modo papel (TB-35) con el feed, los datos en vivo y el runner reales y un funding controlado por el
// test: un cierre incompleto por funding no se evalúa (ni a closeBarrierMs ni a slowCloseBarrierMs), se completa más tarde sin repetir
// señales, y el aviso de un cierre posterior descarta el pendiente y saca su señal atrasada una sola vez. Sin red ni base.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { parseMarketConfig } from '../config/market.js';
import { parsePaperConfig } from '../config/paper.js';
import { defaultRiskConfig } from '../config/risk.js';
import { defaultTrendConfig } from '../config/trend.js';
import { INTERVAL_MS, type ExchangeAdapter, type FundingRateRow } from '../exchange/types.js';
import { createMarketFeed } from '../market/feed.js';
import { createLiveMarketData } from '../market/live-data.js';
import { HOUR_MS, T0, cycleBars, fastRegimeConfig, rawFrom1h, testFilters, type Cycle } from '../../tests/helpers/backtest-scenarios.js';
import { createFakeExchange, type FakeExchange } from '../../tests/helpers/fake-exchange.js';
import { createPaperRunner } from './paper-runner.js';
import type { PaperRun } from './replay.js';

const SYMBOL = 'SOLUSDT';
const DAY_MS = INTERVAL_MS['1d'];
const CYCLE: Cycle = { trend: 289, pullback: 6, after: 'flat' };
/** La señal del DCA sale al cierre de la hora 296; ese mismo cierre es un cobro de funding. */
const SIGNAL_HOUR = 296;
const full = rawFrom1h(SYMBOL, cycleBars([CYCLE]));
const hourAt = (n: number): number => T0 + n * HOUR_MS;
const iso = (n: number): string => new Date(hourAt(n)).toISOString();

const run: PaperRun = {
  startedAt: T0,
  symbols: [SYMBOL],
  strategies: ['dca'],
  configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig },
  costs: { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 },
  account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
  regimeConfig: fastRegimeConfig,
  trendConfig: defaultTrendConfig,
};
const marketConfig = parseMarketConfig({ symbols: [SYMBOL], intervals: ['1h', '4h', '1d'], reconnectBaseMs: 10, reconnectMaxMs: 20 });
const paperConfig = parsePaperConfig({ closeBarrierMs: 20, slowCloseBarrierMs: 100, fundingRetryMs: 10, fundingLateRetryMs: 20 });

const makeLogger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
type Logger = ReturnType<typeof makeLogger>;

function logged(logger: Logger, msg: string): Record<string, unknown>[] {
  return [logger.info, logger.warn, logger.error]
    .flatMap((fn) => fn.mock.calls as [Record<string, unknown>, string][])
    .filter(([, m]) => m === msg)
    .map(([context]) => context);
}

const approved = (logger: Logger) => logged(logger, 'paper_signal').filter((s) => s.status === 'approved');
const replayed = (logger: Logger, hours: number) => logged(logger, 'paper_replay').some((r) => r.t === iso(hours));

function serve(exchange: FakeExchange, hours: number): void {
  const until = hourAt(hours);
  exchange.setRest({ symbol: SYMBOL, interval: '1h' }, full.candles1h.filter((c) => c.openTime + HOUR_MS <= until));
  exchange.setRest({ symbol: SYMBOL, interval: '4h' }, full.candles4h.filter((c) => c.openTime + 4 * HOUR_MS <= until));
  exchange.setRest({ symbol: SYMBOL, interval: '1d' }, full.candles1d.filter((c) => c.openTime + DAY_MS <= until));
}

function fireHour(exchange: FakeExchange, n: number): void {
  const end = hourAt(n + 1);
  const candle1h = full.candles1h.find((c) => c.openTime === hourAt(n));
  if (candle1h === undefined) throw new Error(`sin vela de 1h en la hora ${n}`);
  exchange.fire(candle1h);
  const candle4h = full.candles4h.find((c) => c.openTime + 4 * HOUR_MS === end);
  if (candle4h !== undefined) exchange.fire(candle4h);
  const candle1d = full.candles1d.find((c) => c.openTime + DAY_MS === end);
  if (candle1d !== undefined) exchange.fire(candle1d);
}

interface Bot {
  exchange: FakeExchange;
  logger: Logger;
  rows: FundingRateRow[];
  /** Corre el reloj `ms` hacia adelante (además del tiempo real que pasa). */
  jump(ms: number): void;
  stop(): Promise<void>;
}

/** Arranca como `startApp`, con reloj que avanza en tiempo real y un cobro de funding a la hora 296 cuya fila controla el test. */
async function boot(exchange: FakeExchange): Promise<Bot> {
  const rows: FundingRateRow[] = [];
  const adapter: ExchangeAdapter = {
    ...exchange,
    getExchangeInfo: () => Promise.resolve(new Map([[SYMBOL, testFilters(SYMBOL)]])),
    getFunding: (symbols) =>
      Promise.resolve(new Map(symbols.map((symbol) => [symbol, { symbol, markPrice: 100, lastFundingRate: 0.0001, nextFundingTime: hourAt(SIGNAL_HOUR), time: T0 }]))),
    getFundingRateHistory: (symbol, { startTime, endTime }) =>
      Promise.resolve(rows.filter((r) => r.symbol === symbol && r.fundingTime >= startTime && r.fundingTime <= endTime)),
  };
  const logger = makeLogger();
  let offset = hourAt(SIGNAL_HOUR) + 1_000 - Date.now();
  const clock = { now: () => Date.now() + offset };
  const feed = createMarketFeed({ adapter, config: marketConfig, logger, random: () => 1 });
  const data = createLiveMarketData({
    adapter,
    feed,
    symbols: [SYMBOL],
    runStart: run.startedAt,
    historyCandles: marketConfig.historyCandles,
    historyDays: run.trendConfig.historyDays,
    intervals: marketConfig.intervals,
    config: paperConfig,
    logger,
    clock,
  });
  createPaperRunner({ run, data, config: paperConfig, logger, clock });
  await feed.start();
  await data.start();
  const bot: Bot = {
    exchange,
    logger,
    rows,
    jump: (ms) => {
      offset += ms;
    },
    stop: async () => {
      data.stop();
      await feed.stop();
    },
  };
  running.push(bot);
  return bot;
}

const running: Bot[] = [];
afterEach(async () => {
  for (const bot of running.splice(0)) await bot.stop();
});

const fundingRow = (n: number): FundingRateRow => ({ symbol: SYMBOL, fundingTime: hourAt(n), fundingRate: 0.0001, markPrice: 100 });

/** Deja al bot con todo el cierre 296 menos la fila de funding. */
async function untilIncompleteClose(): Promise<Bot> {
  const exchange = createFakeExchange();
  serve(exchange, SIGNAL_HOUR - 2);
  const bot = await boot(exchange);
  fireHour(exchange, SIGNAL_HOUR - 2);
  await vi.waitFor(() => expect(replayed(bot.logger, SIGNAL_HOUR - 1)).toBe(true), { timeout: 2_000 });
  fireHour(exchange, SIGNAL_HOUR - 1);
  return bot;
}

describe('cierre incompleto por funding', () => {
  it('a closeBarrierMs avisa close_barrier_timeout con el funding que falta y no evalúa el cierre', async () => {
    const bot = await untilIncompleteClose();
    await vi.waitFor(() => expect(logged(bot.logger, 'close_barrier_timeout')).toHaveLength(1), { timeout: 2_000 });
    expect(logged(bot.logger, 'close_barrier_timeout')[0]).toMatchObject({ t: iso(SIGNAL_HOUR), missing: [], fundingMissing: [SYMBOL] });
    expect(replayed(bot.logger, SIGNAL_HOUR)).toBe(false);
    expect(approved(bot.logger)).toEqual([]);
    expect(logged(bot.logger, 'paper_signal').filter((s) => s.decidedAt === iso(SIGNAL_HOUR))).toEqual([]);
  });

  it('si la fila llega antes de slowCloseBarrierMs, el cierre se evalúa y la señal sale una sola vez, sin repetirse en los cierres siguientes', async () => {
    const bot = await untilIncompleteClose();
    await vi.waitFor(() => expect(logged(bot.logger, 'close_barrier_timeout')).toHaveLength(1), { timeout: 2_000 });
    bot.rows.push(fundingRow(SIGNAL_HOUR));
    await vi.waitFor(() => expect(replayed(bot.logger, SIGNAL_HOUR)).toBe(true), { timeout: 2_000 });
    expect(logged(bot.logger, 'close_incomplete')).toEqual([]);
    expect(approved(bot.logger)).toEqual([expect.objectContaining({ decidedAt: iso(SIGNAL_HOUR), notify: true })]);

    fireHour(bot.exchange, SIGNAL_HOUR);
    fireHour(bot.exchange, SIGNAL_HOUR);
    await vi.waitFor(() => expect(replayed(bot.logger, SIGNAL_HOUR + 1)).toBe(true), { timeout: 2_000 });
    expect(approved(bot.logger)).toHaveLength(1);
    expect(logged(bot.logger, 'paper_divergence')).toEqual([]);
  });

  it('si la fila no llega a slowCloseBarrierMs no se evalúa; al completarse (con el cierre siguiente en camino) se evalúa en orden y saca su señal atrasada una sola vez', async () => {
    const bot = await untilIncompleteClose();
    await vi.waitFor(() => expect(logged(bot.logger, 'close_incomplete')).toHaveLength(1), { timeout: 2_000 });
    expect(logged(bot.logger, 'close_incomplete')[0]).toMatchObject({ t: iso(SIGNAL_HOUR), fundingMissing: [SYMBOL] });
    expect(replayed(bot.logger, SIGNAL_HOUR)).toBe(false);
    expect(approved(bot.logger)).toEqual([]);

    // La fila se publica tarde y llega el cierre siguiente: el pendiente se completa y se evalúa antes que el siguiente.
    bot.rows.push(fundingRow(SIGNAL_HOUR));
    bot.jump(10 * 60_000);
    fireHour(bot.exchange, SIGNAL_HOUR);
    await vi.waitFor(() => expect(replayed(bot.logger, SIGNAL_HOUR + 1)).toBe(true), { timeout: 2_000 });
    const replays = (n: number) => logged(bot.logger, 'paper_replay').filter((r) => r.t === iso(n)).length;
    expect(replays(SIGNAL_HOUR)).toBe(1);
    expect(approved(bot.logger)).toEqual([expect.objectContaining({ decidedAt: iso(SIGNAL_HOUR), late: true, notify: true })]);

    // El pendiente ya evaluado no vuelve a avisarse ni duplica la señal en los cierres que siguen.
    fireHour(bot.exchange, SIGNAL_HOUR + 1);
    await vi.waitFor(() => expect(replayed(bot.logger, SIGNAL_HOUR + 2)).toBe(true), { timeout: 2_000 });
    expect(replays(SIGNAL_HOUR)).toBe(1);
    expect(replays(SIGNAL_HOUR + 1)).toBe(1);
    expect(approved(bot.logger)).toHaveLength(1);
    const keys = logged(bot.logger, 'paper_signal').map((s) => String(s.decidedAt));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('si la fila llega a los 40 s (después de slowCloseBarrierMs) la señal de T sale enseguida, sin esperar la vela siguiente, una sola vez y sin divergencia', async () => {
    const bot = await untilIncompleteClose();
    await vi.waitFor(() => expect(logged(bot.logger, 'funding_row_late')).toHaveLength(1), { timeout: 2_000 });
    expect(logged(bot.logger, 'funding_row_late')[0]).toEqual({ symbol: SYMBOL, due: iso(SIGNAL_HOUR) });
    expect(replayed(bot.logger, SIGNAL_HOUR)).toBe(false);
    expect(approved(bot.logger)).toEqual([]);

    // Pasan 40 s y Binance publica la fila: el próximo reintento tardío completa el cierre T, sin vela nueva.
    bot.jump(40_000);
    bot.rows.push(fundingRow(SIGNAL_HOUR));
    await vi.waitFor(() => expect(replayed(bot.logger, SIGNAL_HOUR)).toBe(true), { timeout: 2_000 });
    expect(approved(bot.logger)).toEqual([expect.objectContaining({ decidedAt: iso(SIGNAL_HOUR), notify: true })]);
    expect(replayed(bot.logger, SIGNAL_HOUR + 1)).toBe(false);

    // Los cierres que siguen no repiten la señal ni el aviso de funding tardío, y no hay divergencia.
    fireHour(bot.exchange, SIGNAL_HOUR);
    await vi.waitFor(() => expect(replayed(bot.logger, SIGNAL_HOUR + 1)).toBe(true), { timeout: 2_000 });
    expect(logged(bot.logger, 'paper_replay').filter((r) => r.t === iso(SIGNAL_HOUR))).toHaveLength(1);
    expect(approved(bot.logger)).toHaveLength(1);
    expect(logged(bot.logger, 'funding_row_late')).toHaveLength(1);
    expect(logged(bot.logger, 'paper_divergence')).toEqual([]);
  });
});
