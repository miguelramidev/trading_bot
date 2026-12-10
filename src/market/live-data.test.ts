// Tests de los datos en vivo de la corrida (TB-35) con el adaptador falso: la historia con las fechas del backtest, la barrera que espera
// a los pares (y su tope), los cierres de 4h, el funding liquidado y qué ve `rawAt`. Sin red.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseMarketConfig } from '../config/market.js';
import { parsePaperConfig } from '../config/paper.js';
import { INTERVAL_MS, type ExchangeAdapter, type FundingRateRow, type SeriesKey } from '../exchange/types.js';
import { createFakeExchange, makeCandle, makeCandles, type FakeExchange } from '../../tests/helpers/fake-exchange.js';
import { createMarketFeed } from './feed.js';
import { createLiveMarketData, type LiveMarketData } from './live-data.js';

const H = INTERVAL_MS['1h'];
const D = INTERVAL_MS['1d'];
const T0 = Date.UTC(2025, 11, 1);
const RUN_START = T0 + 5 * H;
const SYMBOLS = ['SOLUSDT', 'XRPUSDT'];
const [SOL, XRP] = SYMBOLS as [string, string];
const key = (symbol: string, interval: SeriesKey['interval']): SeriesKey => ({ symbol, interval });
const hour = (n: number): number => T0 + n * H;

const marketConfig = parseMarketConfig({ symbols: SYMBOLS, intervals: ['1h', '4h', '1d'], historyCandles: 10 });
const paperConfig = parsePaperConfig({ closeBarrierMs: 30, slowCloseBarrierMs: 100, fundingRetryMs: 10, fundingLateRetryMs: 20, lateAfterMs: 120_000 });

const makeLogger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
type Logger = ReturnType<typeof makeLogger>;

function logged(logger: Logger, msg: string): Record<string, unknown>[] {
  return [logger.info, logger.warn, logger.error]
    .flatMap((fn) => fn.mock.calls as [Record<string, unknown>, string][])
    .filter(([, m]) => m === msg)
    .map(([context]) => context);
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Historia de cada par: 1h hasta `T0 + 5 h` (el inicio de la corrida), 4h hasta `T0 + 4 h` y 1d hasta `T0`. */
function seed(exchange: FakeExchange, extra1h = 0): void {
  for (const symbol of SYMBOLS) {
    exchange.setRest(key(symbol, '1h'), makeCandles(key(symbol, '1h'), T0, 5 + extra1h));
    exchange.setRest(key(symbol, '4h'), makeCandles(key(symbol, '4h'), T0 - 8 * H, 3));
    exchange.setRest(key(symbol, '1d'), makeCandles(key(symbol, '1d'), T0 - 2 * D, 2));
  }
}

interface Ctx {
  exchange: FakeExchange;
  logger: Logger;
  data: LiveMarketData;
  closes: { t: number; late: boolean }[];
  clock: { now: number };
  stop(): Promise<void>;
}

/** Arma y arranca el feed y los datos en vivo. `adapter` reemplaza al falso para los datos en vivo (el feed usa el falso). */
async function started(options: { extra1h?: number; adapter?: (exchange: FakeExchange) => ExchangeAdapter; realClock?: boolean; now?: number } = {}): Promise<Ctx> {
  const exchange = createFakeExchange();
  seed(exchange, options.extra1h);
  const logger = makeLogger();
  const feed = createMarketFeed({ adapter: exchange, config: marketConfig, logger, random: () => 1 });
  const clock = { now: options.now ?? hour(6) + 1_000 };
  const data = createLiveMarketData({
    adapter: options.adapter?.(exchange) ?? exchange,
    feed,
    symbols: SYMBOLS,
    runStart: RUN_START,
    historyCandles: 2,
    intervals: marketConfig.intervals,
    historyDays: 2,
    config: paperConfig,
    logger,
    clock: { now: () => (options.realClock === true ? Date.now() : clock.now) },
  });
  const closes: Ctx['closes'] = [];
  data.onCloseReady((t, info) => closes.push({ t, late: info.late }));
  await feed.start();
  await data.start();
  return {
    exchange,
    logger,
    data,
    closes,
    clock,
    stop: async () => {
      data.stop();
      await feed.stop();
    },
  };
}

let running: Ctx | null = null;
async function run(options?: Parameters<typeof started>[0]): Promise<Ctx> {
  running = await started(options);
  return running;
}

afterEach(async () => {
  vi.useRealTimers();
  await running?.stop();
  running = null;
});

describe('historia', () => {
  it('baja las velas desde las mismas fechas que el backtest: 1h y 4h desde inicio − historyCandles × 4h y 1d desde inicio − historyDays', async () => {
    const { exchange } = await run();
    const starts = exchange.klinesCalls
      .filter((call) => call.symbol === SOL && call.startTime !== undefined)
      .map((call) => [call.interval, call.startTime]);
    expect(starts).toEqual([
      ['1h', RUN_START - 8 * H],
      ['4h', RUN_START - 8 * H],
      ['1d', RUN_START - 2 * D],
    ]);
  });

  it('pagina el REST de a 1500 velas', async () => {
    const exchange = createFakeExchange();
    const solKey = key(SOL, '1h');
    exchange.setRest(solKey, makeCandles(solKey, T0, 3100));
    const logger = makeLogger();
    const config = parseMarketConfig({ symbols: [SOL], intervals: ['1h', '4h', '1d'], historyCandles: 10 });
    const feed = createMarketFeed({ adapter: exchange, config, logger });
    const data = createLiveMarketData({
      adapter: exchange,
      feed,
      symbols: [SOL],
      runStart: hour(3100),
      historyCandles: 775,
      intervals: config.intervals,
      historyDays: 1,
      config: paperConfig,
      logger,
      clock: { now: () => hour(3100) },
    });
    await feed.start();
    await data.start();
    const starts = exchange.klinesCalls.filter((call) => call.startTime !== undefined && call.interval === '1h').map((call) => call.startTime);
    expect(starts).toEqual([T0, hour(1500), hour(3000)]);
    expect(data.rawAt(hour(3100))[SOL]?.candles1h).toHaveLength(3100);
    data.stop();
    await feed.stop();
  });

  it('con la corrida al día no avisa ningún cierre; con velas posteriores al inicio avisa el último cierre completo', async () => {
    const quiet = await run();
    expect(quiet.closes).toEqual([]);
    await quiet.stop();
    running = null;
    const behind = await run({ extra1h: 2, now: hour(7) + 10 * 60_000 });
    expect(behind.closes).toEqual([{ t: hour(7), late: true }]);
  });

  it('sin los filtros de un par (feed sin arrancar) falla nombrando el par', async () => {
    const exchange = createFakeExchange();
    const logger = makeLogger();
    const feed = createMarketFeed({ adapter: exchange, config: marketConfig, logger });
    const data = createLiveMarketData({
      adapter: exchange, feed, symbols: SYMBOLS, runStart: RUN_START, historyCandles: 2, intervals: marketConfig.intervals, historyDays: 2, config: paperConfig, logger, clock: { now: () => T0 },
    });
    await expect(data.start()).rejects.toThrow('SOLUSDT');
  });
});

describe('temporalidades', () => {
  it.each([
    ['1d', ['1h', '4h']],
    ['4h y 1d', ['1h']],
  ] as const)('si market.intervals no trae %s falla al crear los datos, con un mensaje claro', (_missing, intervals) => {
    const exchange = createFakeExchange();
    const logger = makeLogger();
    const feed = createMarketFeed({ adapter: exchange, config: parseMarketConfig({ symbols: SYMBOLS, intervals: [...intervals] }), logger });
    expect(() =>
      createLiveMarketData({
        adapter: exchange, feed, symbols: SYMBOLS, runStart: RUN_START, historyCandles: 2, intervals, historyDays: 2, config: paperConfig, logger, clock: { now: () => T0 },
      }),
    ).toThrow(/market\.intervals.*falta/);
  });
});

describe('barrera del cierre', () => {
  it('no avisa hasta tener la vela de los dos pares, y avisa una sola vez', async () => {
    const { exchange, closes } = await run();
    exchange.fire(makeCandle(key(SOL, '1h'), hour(5)));
    await flush();
    expect(closes).toEqual([]);
    exchange.fire(makeCandle(key(XRP, '1h'), hour(5)));
    await flush();
    expect(closes).toEqual([{ t: hour(6), late: false }]);
  });

  it('si un par no llega, avisa a closeBarrierMs, da el cierre por incompleto a slowCloseBarrierMs y no lo evalúa; al llegar la vela lo avisa', async () => {
    const { exchange, closes, logger, data } = await run();
    vi.useFakeTimers();
    exchange.fire(makeCandle(key(SOL, '1h'), hour(5)));
    await vi.advanceTimersByTimeAsync(paperConfig.closeBarrierMs + 1);
    expect(closes).toEqual([]);
    expect(logged(logger, 'close_barrier_timeout')).toEqual([
      { t: new Date(hour(6)).toISOString(), missing: ['XRPUSDT|1h'], fundingMissing: [], waitedMs: paperConfig.closeBarrierMs },
    ]);
    await vi.advanceTimersByTimeAsync(paperConfig.slowCloseBarrierMs);
    expect(closes).toEqual([]);
    expect(logged(logger, 'close_incomplete')).toEqual([
      { t: new Date(hour(6)).toISOString(), missing: ['XRPUSDT|1h'], fundingMissing: [], waitedMs: paperConfig.slowCloseBarrierMs },
    ]);
    exchange.fire(makeCandle(key(XRP, '1h'), hour(5)));
    await vi.advanceTimersByTimeAsync(1);
    expect(closes.map((c) => c.t)).toEqual([hour(6)]);
    expect(data.rawAt(hour(6))[XRP]?.candles1h.at(-1)?.openTime).toBe(hour(5));
  });

  it('en un cierre de 4 h espera también la vela de 4h de los dos pares', async () => {
    const { exchange, closes } = await run();
    for (const n of [5, 6, 7]) {
      for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(n)));
    }
    await flush();
    expect(closes.map((c) => c.t)).toEqual([hour(6), hour(7)]);
    exchange.fire(makeCandle(key(SOL, '4h'), hour(4)));
    await flush();
    expect(closes.map((c) => c.t)).toEqual([hour(6), hour(7)]);
    exchange.fire(makeCandle(key(XRP, '4h'), hour(4)));
    await flush();
    expect(closes.map((c) => c.t)).toEqual([hour(6), hour(7), hour(8)]);
  });

  it('tras un corte, un cierre intermedio espera la 4h pendiente de un par antes de avisar', async () => {
    const { exchange, closes } = await run();
    // Los pares llegan al cierre de las 06:00 pero la 4h de XRP (que cerró a las 08:00) todavía no.
    for (const n of [5, 6, 7]) {
      for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(n)));
    }
    exchange.fire(makeCandle(key(SOL, '4h'), hour(4)));
    for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(8)));
    await flush();
    expect(closes.map((c) => c.t)).toEqual([hour(6), hour(7)]);
    exchange.fire(makeCandle(key(XRP, '4h'), hour(4)));
    await flush();
    expect(closes.map((c) => c.t)).toEqual([hour(6), hour(7), hour(8), hour(9)]);
  });

  it('marca el aviso como atrasado si pasó más de lateAfterMs desde el cierre', async () => {
    const ctx = await run();
    ctx.clock.now = hour(6) + 10 * 60_000;
    for (const symbol of SYMBOLS) ctx.exchange.fire(makeCandle(key(symbol, '1h'), hour(5)));
    await flush();
    expect(ctx.closes).toEqual([{ t: hour(6), late: true }]);
  });
});

describe('rawAt', () => {
  it('trae solo las velas cerradas hasta T, los filtros de la corrida y las series de las tres temporalidades', async () => {
    const { exchange, data } = await run();
    for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(5)));
    for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(6)));
    await flush();
    const raw = data.rawAt(hour(6));
    expect(Object.keys(raw)).toEqual(SYMBOLS);
    const sol = raw[SOL];
    expect(sol?.candles1h.at(-1)?.openTime).toBe(hour(5));
    expect(sol?.candles4h.at(-1)?.openTime).toBe(hour(0));
    expect(sol?.candles1d.at(-1)?.openTime).toBe(T0 - D);
    expect(sol?.filters.tickDecimals).toBeGreaterThan(0);
    expect(data.rawAt(hour(7))[SOL]?.candles1h.at(-1)?.openTime).toBe(hour(6));
  });
});

describe('funding liquidado', () => {
  const row = (symbol: string, fundingTime: number): FundingRateRow => ({ symbol, fundingTime, fundingRate: 0.0001, markPrice: 100 });

  /** Adaptador con funding propio: el próximo cobro de los dos pares es a las 06:00 y las filas las controla el test. */
  function withFunding(rows: FundingRateRow[]): (exchange: FakeExchange) => ExchangeAdapter {
    return (exchange) => ({
      ...exchange,
      getFunding: (symbols) =>
        Promise.resolve(
          new Map(symbols.map((symbol) => [symbol, { symbol, markPrice: 100, lastFundingRate: 0.0001, nextFundingTime: hour(6), time: T0 }])),
        ),
      getFundingRateHistory: (symbol, { startTime, endTime }) =>
        Promise.resolve(rows.filter((r) => r.symbol === symbol && r.fundingTime >= startTime && r.fundingTime <= endTime)),
    });
  }

  it('si la fila del cobro todavía no está, reintenta y avisa el cierre con la fila ya publicada', async () => {
    const rows: FundingRateRow[] = [];
    const { exchange, closes, data, logger } = await run({ adapter: withFunding(rows), realClock: true });
    for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(5)));
    setTimeout(() => rows.push(row(SOL, hour(6)), row(XRP, hour(6))), 15);
    await vi.waitFor(() => expect(closes).toHaveLength(1), { timeout: 2_000 });
    expect(data.rawAt(hour(6))[SOL]?.funding.map((r) => r.fundingTime)).toEqual([hour(6)]);
    expect(logged(logger, 'funding_row_late')).toEqual([]);
  });

  it('si la fila no aparece en slowCloseBarrierMs, registra funding_row_late y close_incomplete y no evalúa el cierre', async () => {
    const { exchange, closes, logger } = await run({ adapter: withFunding([]), realClock: true });
    for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(5)));
    await vi.waitFor(() => expect(logged(logger, 'close_incomplete')).toHaveLength(1), { timeout: 2_000 });
    await vi.waitFor(() => expect(logged(logger, 'funding_row_late')).toHaveLength(SYMBOLS.length), { timeout: 2_000 });
    expect(logged(logger, 'funding_row_late').map((l) => l.symbol)).toEqual(SYMBOLS);
    expect(logged(logger, 'close_incomplete')[0]).toMatchObject({ missing: [], fundingMissing: SYMBOLS });
    expect(closes).toEqual([]);
  });

  it('si la fila llega después del tope, el cierre sale apenas llega, sin esperar la vela siguiente, y funding_row_late se registra una vez por cobro', async () => {
    const rows: FundingRateRow[] = [];
    const { exchange, closes, data, logger } = await run({ adapter: withFunding(rows), realClock: true });
    for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(5)));
    await vi.waitFor(() => expect(logged(logger, 'funding_row_late')).toHaveLength(SYMBOLS.length), { timeout: 2_000 });
    expect(closes).toEqual([]);
    rows.push(row(SOL, hour(6)), row(XRP, hour(6)));
    await vi.waitFor(() => expect(closes.map((c) => c.t)).toEqual([hour(6)]), { timeout: 2_000 });
    expect(data.rawAt(hour(6))[XRP]?.funding.map((r) => r.fundingTime)).toEqual([hour(6)]);
    expect(logged(logger, 'funding_row_late')).toHaveLength(SYMBOLS.length);
  });

  it('un solo pedido de funding por par a la vez: dos cierres seguidos comparten la espera y la fila no se pierde ni se duplica', async () => {
    const rows: FundingRateRow[] = [];
    const inFlight: Record<string, number> = {};
    const maxInFlight: Record<string, number> = {};
    const gates: (() => void)[] = [];
    let gated = false;
    const adapter = (exchange: FakeExchange): ExchangeAdapter => ({
      ...withFunding(rows)(exchange),
      getFundingRateHistory: async (symbol, { startTime, endTime }) => {
        if (!gated) return rows.filter((r) => r.symbol === symbol && r.fundingTime >= startTime && r.fundingTime <= endTime);
        inFlight[symbol] = (inFlight[symbol] ?? 0) + 1;
        maxInFlight[symbol] = Math.max(maxInFlight[symbol] ?? 0, inFlight[symbol] ?? 0);
        await new Promise<void>((resolve) => gates.push(resolve));
        inFlight[symbol] = (inFlight[symbol] ?? 0) - 1;
        return rows.filter((r) => r.symbol === symbol && r.fundingTime >= startTime && r.fundingTime <= endTime);
      },
    });
    const { exchange, closes, data } = await run({ adapter: (fake) => adapter(fake), realClock: true, extra1h: 0 });
    gated = true;
    const release = async (): Promise<void> => {
      while (gates.length > 0) gates.shift()?.();
      await flush();
    };
    for (const n of [5, 6]) for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(n)));
    await flush();
    rows.push(row(SOL, hour(6)), row(XRP, hour(6)));
    for (let i = 0; i < 5; i++) await release();
    await vi.waitFor(() => expect(closes.map((c) => c.t)).toContain(hour(7)), { timeout: 2_000 });
    expect(maxInFlight).toEqual({ SOLUSDT: 1, XRPUSDT: 1 });
    expect(data.rawAt(hour(7))[SOL]?.funding.map((r) => r.fundingTime)).toEqual([hour(6)]);
  });

  it('después de una hora sin la fila deja de pedir el funding y no queda ningún timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const calls: string[] = [];
    const adapter = (exchange: FakeExchange): ExchangeAdapter => ({
      ...withFunding([])(exchange),
      getFundingRateHistory: (symbol) => {
        calls.push(symbol);
        return Promise.resolve([]);
      },
    });
    const { exchange, closes, clock, logger } = await run({ adapter });
    const baseTimers = vi.getTimerCount();
    for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(5)));
    // El reloj del test no avanza solo: lo movemos junto con los timers.
    for (let i = 0; i < 10; i++) {
      clock.now += 50;
      await vi.advanceTimersByTimeAsync(50);
    }
    // Pasó el tope de slowCloseBarrierMs: sigue pidiendo cada fundingLateRetryMs y lo avisó una vez por par.
    expect(logged(logger, 'funding_row_late')).toHaveLength(SYMBOLS.length);
    const before = calls.length;
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.length).toBeGreaterThan(before);

    // La hora se cumple: el próximo reintento es el último.
    clock.now += 61 * 60_000;
    await vi.advanceTimersByTimeAsync(100);
    const atCap = calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls.length).toBe(atCap);
    expect(vi.getTimerCount()).toBe(baseTimers);
    expect(logged(logger, 'funding_row_late')).toHaveLength(SYMBOLS.length);
    expect(closes).toEqual([]);
  });

  it('con la config por defecto, 5 pares y la fila que nunca llega, los reintentos de 5 minutos usan limit ≤ 200 y quedan bajo el tope de 500 pedidos', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const five = ['SOLUSDT', 'XRPUSDT', 'AAVEUSDT', 'BNBUSDT', 'NEARUSDT'];
    const exchange = createFakeExchange();
    for (const symbol of five) {
      exchange.setRest(key(symbol, '1h'), makeCandles(key(symbol, '1h'), T0, 5));
      exchange.setRest(key(symbol, '4h'), makeCandles(key(symbol, '4h'), T0 - 8 * H, 3));
      exchange.setRest(key(symbol, '1d'), makeCandles(key(symbol, '1d'), T0 - 2 * D, 2));
    }
    const config = parseMarketConfig({ symbols: five, intervals: ['1h', '4h', '1d'], historyCandles: 10 });
    const logger = makeLogger();
    const feed = createMarketFeed({ adapter: exchange, config, logger, random: () => 1 });
    const limits: (number | undefined)[] = [];
    let counting = false;
    const adapter: ExchangeAdapter = {
      ...withFunding([])(exchange),
      getFundingRateHistory: (_symbol, { limit }) => {
        if (counting) limits.push(limit);
        return Promise.resolve([]);
      },
    };
    const clock = { now: hour(6) + 1_000 };
    const data = createLiveMarketData({
      adapter, feed, symbols: five, runStart: RUN_START, historyCandles: 2, intervals: config.intervals, historyDays: 2,
      config: parsePaperConfig({}), logger, clock: { now: () => clock.now },
    });
    await feed.start();
    await data.start();
    counting = true;
    for (const symbol of five) exchange.fire(makeCandle(key(symbol, '1h'), hour(5)));
    for (let i = 0; i < 300; i++) {
      clock.now += 1_000;
      await vi.advanceTimersByTimeAsync(1_000);
    }
    data.stop();
    await feed.stop();
    expect(limits.length).toBeGreaterThan(five.length);
    expect(Math.max(...limits.map((limit) => limit ?? 0))).toBeLessThanOrEqual(200);
    // Con limit ≤ 200 el tope de Binance es 500 pedidos cada 5 minutos por IP.
    expect(limits.length).toBeLessThan(500);
  });

  it('si getFunding falla después de que llegó la fila, el cierre sale igual', async () => {
    const rows: FundingRateRow[] = [];
    let failing = false;
    const adapter = (exchange: FakeExchange): ExchangeAdapter => ({
      ...withFunding(rows)(exchange),
      getFunding: (symbols) => {
        if (failing) return Promise.reject(new Error('getFunding caído'));
        return withFunding(rows)(exchange).getFunding(symbols);
      },
    });
    const { exchange, closes, logger } = await run({ adapter, realClock: true });
    failing = true;
    for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(5)));
    setTimeout(() => rows.push(row(SOL, hour(6)), row(XRP, hour(6))), 15);
    await vi.waitFor(() => expect(closes.map((c) => c.t)).toEqual([hour(6)]), { timeout: 2_000 });
    expect(logged(logger, 'funding_settle_failed')).toHaveLength(SYMBOLS.length);
  });

  it('después de stop() no hay más llamadas a getFundingRateHistory, aunque el pedido en curso termine', async () => {
    const release: (() => void)[] = [];
    let calls = 0;
    let gated = false;
    const adapter = (exchange: FakeExchange): ExchangeAdapter => ({
      ...withFunding([])(exchange),
      getFundingRateHistory: async () => {
        if (!gated) return [];
        calls += 1;
        await new Promise<void>((resolve) => release.push(resolve));
        return [];
      },
    });
    const { exchange, data } = await run({ adapter, realClock: true });
    gated = true;
    for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(5)));
    await vi.waitFor(() => expect(calls).toBe(SYMBOLS.length));
    data.stop();
    while (release.length > 0) release.shift()?.();
    await flush();
    await flush();
    expect(calls).toBe(SYMBOLS.length);
  });

  it('si stop() llega mientras espera entre reintentos, no vuelve a pedir el funding al despertar', async () => {
    let calls = 0;
    let counting = false;
    const adapter = (exchange: FakeExchange): ExchangeAdapter => ({
      ...withFunding([])(exchange),
      getFundingRateHistory: () => {
        if (counting) calls += 1;
        return Promise.resolve([]);
      },
    });
    const { exchange, data } = await run({ adapter, realClock: true });
    counting = true;
    for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(5)));
    await vi.waitFor(() => expect(calls).toBe(SYMBOLS.length));
    await flush();
    data.stop();
    await flush();
    await flush();
    expect(calls).toBe(SYMBOLS.length);
  });

  it('la descarga inicial pide 1000 filas y los reintentos 100 desde el último fundingTime + 1', async () => {
    const seen: { limit: number | undefined; startTime: number | undefined }[] = [];
    let counting = false;
    const rows = [row(SOL, hour(-8)), row(SOL, hour(-4))];
    const initial: (number | undefined)[] = [];
    const adapter = (exchange: FakeExchange): ExchangeAdapter => ({
      ...withFunding(rows)(exchange),
      getFundingRateHistory: (symbol, params) => {
        if (symbol === SOL) {
          if (counting) seen.push({ limit: params.limit, startTime: params.startTime });
          else initial.push(params.limit);
        }
        return withFunding(rows)(exchange).getFundingRateHistory(symbol, params);
      },
    });
    const { exchange } = await run({ adapter, realClock: true });
    counting = true;
    for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(5)));
    await vi.waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(2));
    expect(initial).toEqual([1000]);
    expect(seen.every((call) => call.limit === 100)).toBe(true);
    expect(seen.every((call) => call.startTime === hour(-4) + 1)).toBe(true);
  });

  it('con el próximo cobro en el futuro no consulta el funding ni espera', async () => {
    const rows: FundingRateRow[] = [];
    const calls: string[] = [];
    const adapter = (exchange: FakeExchange): ExchangeAdapter => ({
      ...withFunding(rows)(exchange),
      getFundingRateHistory: (symbol) => {
        calls.push(symbol);
        return Promise.resolve([]);
      },
      getFunding: (symbols) =>
        Promise.resolve(new Map(symbols.map((symbol) => [symbol, { symbol, markPrice: 1, lastFundingRate: 0, nextFundingTime: hour(9), time: T0 }]))),
    });
    const { exchange, closes } = await run({ adapter });
    const afterStart = calls.length;
    for (const symbol of SYMBOLS) exchange.fire(makeCandle(key(symbol, '1h'), hour(5)));
    await flush();
    expect(closes).toHaveLength(1);
    expect(calls).toHaveLength(afterStart);
  });
});
