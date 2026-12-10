// Tests del orquestador del modo papel (TB-35) con el adaptador falso, el feed y los datos en vivo reales: la señal sale una sola vez al
// cierre de su vela, un corte con reconexión y un reinicio no repiten señales y las del corte salen atrasadas. Sin red ni base.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { parseMarketConfig } from '../config/market.js';
import { parsePaperConfig } from '../config/paper.js';
import { defaultRiskConfig } from '../config/risk.js';
import { defaultTrendConfig } from '../config/trend.js';
import { INTERVAL_MS, type ExchangeAdapter } from '../exchange/types.js';
import { createMarketFeed } from '../market/feed.js';
import { createLiveMarketData } from '../market/live-data.js';
import { HOUR_MS, T0, cycleBars, fastRegimeConfig, rawFrom1h, testFilters, type Cycle } from '../../tests/helpers/backtest-scenarios.js';
import { createFakeExchange, type FakeExchange } from '../../tests/helpers/fake-exchange.js';
import { buildPaperRun, createPaperRunner, nextFullHour, type PaperRunner } from './paper-runner.js';
import type { PaperRun } from './replay.js';

const SYMBOL = 'SOLUSDT';
const DAY_MS = INTERVAL_MS['1d'];
/** Tendencia, retroceso y vela de confirmación: la señal del DCA sale al cierre de la hora 296. */
const CYCLE: Cycle = { trend: 289, pullback: 6, after: 'flat' };
const SIGNAL_HOUR = 296;
const full = rawFrom1h(SYMBOL, cycleBars([CYCLE]));
const hourAt = (n: number): number => T0 + n * HOUR_MS;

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
const paperConfig = parsePaperConfig({ closeBarrierMs: 20, slowCloseBarrierMs: 100 });

const makeLogger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
type Logger = ReturnType<typeof makeLogger>;

function logged(logger: Logger, msg: string): Record<string, unknown>[] {
  return [logger.info, logger.warn, logger.error]
    .flatMap((fn) => fn.mock.calls as [Record<string, unknown>, string][])
    .filter(([, m]) => m === msg)
    .map(([context]) => context);
}

/** Señales aprobadas que el runner registró (las rechazadas del arranque no cuentan). */
const approved = (logger: Logger) => logged(logger, 'paper_signal').filter((s) => s.status === 'approved');

/** El REST del adaptador falso con todas las velas que cerraron hasta la hora `hours` (desde T0). */
function serve(exchange: FakeExchange, hours: number): void {
  const until = hourAt(hours);
  exchange.setRest({ symbol: SYMBOL, interval: '1h' }, full.candles1h.filter((c) => c.openTime + HOUR_MS <= until));
  exchange.setRest({ symbol: SYMBOL, interval: '4h' }, full.candles4h.filter((c) => c.openTime + 4 * HOUR_MS <= until));
  exchange.setRest({ symbol: SYMBOL, interval: '1d' }, full.candles1d.filter((c) => c.openTime + DAY_MS <= until));
}

/** El websocket entrega lo que cierra en la hora `n` (la vela de 1h que empieza en `n`, y la de 4h o 1d si cierran ahí). */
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
  runner: PaperRunner;
  clock: { now: number };
  stop(): Promise<void>;
}

/** Arranca feed, datos en vivo y runner como `startApp`, con filtros del escenario. `recorded` es lo que dejó otro runner. */
async function boot(exchange: FakeExchange, now: number, recorded: ReturnType<PaperRunner['recorded']> = []): Promise<Bot> {
  const adapter: ExchangeAdapter = { ...exchange, getExchangeInfo: () => Promise.resolve(new Map([[SYMBOL, testFilters(SYMBOL)]])) };
  const logger = makeLogger();
  const clock = { now };
  const feed = createMarketFeed({ adapter, config: marketConfig, logger, random: () => 1 });
  const data = createLiveMarketData({
    adapter,
    feed,
    symbols: [SYMBOL],
    runStart: run.startedAt,
    historyCandles: marketConfig.historyCandles,
    intervals: marketConfig.intervals,
    historyDays: run.trendConfig.historyDays,
    config: paperConfig,
    logger,
    clock: { now: () => clock.now },
  });
  const runner = createPaperRunner({ run, data, config: paperConfig, logger, clock: { now: () => clock.now }, recorded });
  await feed.start();
  await data.start();
  const bot: Bot = {
    exchange,
    logger,
    runner,
    clock,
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

const evaluatedAt = (bot: Bot, hours: number) => (): void => {
  expect(logged(bot.logger, 'paper_replay').some((r) => r.t === new Date(hourAt(hours)).toISOString())).toBe(true);
};

describe('una señal en vivo', () => {
  it('sale una sola vez, al cierre de su vela, no atrasada, con replayMs y latencia', async () => {
    const exchange = createFakeExchange();
    serve(exchange, SIGNAL_HOUR - 2);
    const bot = await boot(exchange, hourAt(SIGNAL_HOUR - 2) + 1_000);
    for (const n of [SIGNAL_HOUR - 2, SIGNAL_HOUR - 1]) {
      bot.clock.now = hourAt(n + 1) + 2_000;
      fireHour(exchange, n);
    }
    await vi.waitFor(evaluatedAt(bot, SIGNAL_HOUR), { timeout: 2_000 });
    expect(approved(bot.logger)).toEqual([
      expect.objectContaining({ symbol: SYMBOL, strategy: 'dca', decidedAt: new Date(hourAt(SIGNAL_HOUR)).toISOString(), late: false, notify: true }),
    ]);
    const replay = logged(bot.logger, 'paper_replay').find((r) => r.t === new Date(hourAt(SIGNAL_HOUR)).toISOString());
    expect(replay).toMatchObject({ newSignals: 1, latencyMs: 2_000 });
    expect(typeof replay?.replayMs).toBe('number');
    // Un cierre más y la vela repetida: no hay señales nuevas.
    bot.clock.now = hourAt(SIGNAL_HOUR + 1) + 2_000;
    fireHour(exchange, SIGNAL_HOUR);
    fireHour(exchange, SIGNAL_HOUR);
    await vi.waitFor(evaluatedAt(bot, SIGNAL_HOUR + 1), { timeout: 2_000 });
    expect(approved(bot.logger)).toHaveLength(1);
  });

  it('ignora los cierres anteriores o iguales al inicio de la corrida', async () => {
    const exchange = createFakeExchange();
    serve(exchange, 0);
    const bot = await boot(exchange, T0);
    expect(logged(bot.logger, 'paper_replay')).toEqual([]);
    expect(logged(bot.logger, 'paper_replay_failed')).toEqual([]);
  });
});

describe('cierre incompleto', () => {
  it('si la 4h del cierre no llega en slowCloseBarrierMs, no evalúa el cierre; cuando llega, la señal sale atrasada', async () => {
    const exchange = createFakeExchange();
    serve(exchange, SIGNAL_HOUR - 2);
    const bot = await boot(exchange, hourAt(SIGNAL_HOUR - 2) + 1_000);
    fireHour(exchange, SIGNAL_HOUR - 2);
    await vi.waitFor(evaluatedAt(bot, SIGNAL_HOUR - 1), { timeout: 2_000 });
    // La vela de 1h del cierre 296 llega, la de 4h que cierra a la misma hora no.
    const candle1h = full.candles1h.find((c) => c.openTime === hourAt(SIGNAL_HOUR - 1));
    if (candle1h === undefined) throw new Error('sin vela de 1h');
    exchange.fire(candle1h);
    await vi.waitFor(() => expect(logged(bot.logger, 'close_incomplete')).toHaveLength(1), { timeout: 2_000 });
    expect(logged(bot.logger, 'paper_replay').some((r) => r.t === new Date(hourAt(SIGNAL_HOUR)).toISOString())).toBe(false);
    expect(approved(bot.logger)).toEqual([]);

    bot.clock.now = hourAt(SIGNAL_HOUR) + 10 * 60_000;
    const candle4h = full.candles4h.find((c) => c.openTime + 4 * HOUR_MS === hourAt(SIGNAL_HOUR));
    if (candle4h === undefined) throw new Error('sin vela de 4h');
    exchange.fire(candle4h);
    await vi.waitFor(evaluatedAt(bot, SIGNAL_HOUR), { timeout: 2_000 });
    expect(approved(bot.logger)).toEqual([
      expect.objectContaining({ decidedAt: new Date(hourAt(SIGNAL_HOUR)).toISOString(), late: true }),
    ]);
  });
});

describe('corte, reconexión y reinicio', () => {
  it('un corte con reconexión rellena el hueco, saca la señal del corte como atrasada y no repite ninguna', async () => {
    const exchange = createFakeExchange();
    serve(exchange, SIGNAL_HOUR - 4);
    const bot = await boot(exchange, hourAt(SIGNAL_HOUR - 4) + 1_000);
    fireHour(exchange, SIGNAL_HOUR - 4);
    await vi.waitFor(evaluatedAt(bot, SIGNAL_HOUR - 3), { timeout: 2_000 });
    expect(approved(bot.logger)).toEqual([]);

    exchange.cut();
    serve(exchange, SIGNAL_HOUR + 2);
    bot.clock.now = hourAt(SIGNAL_HOUR + 2) + 1_000;
    exchange.reconnect();
    await vi.waitFor(evaluatedAt(bot, SIGNAL_HOUR + 2), { timeout: 2_000 });

    expect(approved(bot.logger)).toEqual([
      expect.objectContaining({ decidedAt: new Date(hourAt(SIGNAL_HOUR)).toISOString(), late: true }),
    ]);
    expect(logged(bot.logger, 'paper_divergence')).toEqual([]);
    expect(logged(bot.logger, 'paper_replay_failed')).toEqual([]);
    const keys = logged(bot.logger, 'paper_signal').map((s) => `${String(s.symbol)}|${String(s.decidedAt)}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('tras un reinicio con lo registrado no repite señales; las del corte salen atrasadas y un segundo reinicio ya no trae nada', async () => {
    const exchange = createFakeExchange();
    serve(exchange, SIGNAL_HOUR - 4);
    const first = await boot(exchange, hourAt(SIGNAL_HOUR - 4) + 1_000);
    await vi.waitFor(evaluatedAt(first, SIGNAL_HOUR - 4), { timeout: 2_000 });
    const recordedBefore = first.runner.recorded();
    await first.stop();

    // El bot estuvo caído hasta después de la señal.
    serve(exchange, SIGNAL_HOUR + 2);
    const second = await boot(exchange, hourAt(SIGNAL_HOUR + 2) + 1_000, recordedBefore);
    await vi.waitFor(evaluatedAt(second, SIGNAL_HOUR + 2), { timeout: 2_000 });
    expect(approved(second.logger)).toEqual([
      expect.objectContaining({ decidedAt: new Date(hourAt(SIGNAL_HOUR)).toISOString(), late: true }),
    ]);
    const recordedAfter = second.runner.recorded();
    await second.stop();

    const third = await boot(exchange, hourAt(SIGNAL_HOUR + 2) + 5_000, recordedAfter);
    await vi.waitFor(evaluatedAt(third, SIGNAL_HOUR + 2), { timeout: 2_000 });
    expect(logged(third.logger, 'paper_signal')).toEqual([]);
    expect(logged(third.logger, 'paper_outcome')).toEqual([]);
  });
});

describe('arranque de la corrida', () => {
  it('buildPaperRun usa las estrategias habilitadas (hoy solo dca) y el capital fijo del backtest', () => {
    const built = buildPaperRun(T0, ['SOLUSDT']);
    expect(built.strategies).toEqual(['dca']);
    expect(built.account.fixedCapital).toBe(defaultBacktestConfig.fixedCapital);
    expect(built.startedAt).toBe(T0);
  });

  it('nextFullHour da la próxima hora en punto, también si ya es una hora en punto', () => {
    expect(nextFullHour(hourAt(5) + 1)).toBe(hourAt(6));
    expect(nextFullHour(hourAt(5))).toBe(hourAt(6));
  });
});
