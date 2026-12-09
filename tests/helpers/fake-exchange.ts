// ExchangeAdapter falso para probar src/market/ y src/app.ts sin red. Filtros y funding (actual e histórico) salen de tests/fixtures/binance/;
// las velas del REST se cargan a mano y el test dispara a mano velas del websocket, cortes y reconexiones.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  INTERVAL_MS,
  type Candle,
  type ExchangeAdapter,
  type Funding,
  type FundingRateRow,
  type Interval,
  type KlineHandlers,
  type KlineSubscription,
  type SeriesKey,
  type SymbolFilters,
} from '../../src/exchange/types.js';

const fixtures = resolve(import.meta.dirname, '../fixtures/binance');

interface RawFilter {
  filterType: string;
  tickSize?: string;
  minQty?: string;
  stepSize?: string;
  notional?: string;
}

function readFixture<T>(name: string): T {
  return JSON.parse(readFileSync(resolve(fixtures, name), 'utf8')) as T;
}

/** Decimales de un texto de Binance: "0.0010" da 3. */
function decimals(text: string): number {
  return (text.split('.')[1] ?? '').replace(/0+$/, '').length;
}

function seriesId(key: SeriesKey): string {
  return `${key.symbol}|${key.interval}`;
}

/** Vela sintética cerrada que empieza en `openTime`. El cierre es `close` o `100 + openTime / intervalo` (distinto por vela). */
export function makeCandle(key: SeriesKey, openTime: number, close?: number): Candle {
  const price = close ?? 100 + (openTime / INTERVAL_MS[key.interval]) % 1000;
  return {
    ...key,
    openTime,
    closeTime: openTime + INTERVAL_MS[key.interval] - 1,
    open: price,
    high: price + 1,
    low: price - 1,
    close: price,
    volume: 10,
    quoteVolume: 1000,
    trades: 5,
  };
}

/** `count` velas contiguas que empiezan en `firstOpenTime`. */
export function makeCandles(key: SeriesKey, firstOpenTime: number, count: number): Candle[] {
  return Array.from({ length: count }, (_, index) => makeCandle(key, firstOpenTime + index * INTERVAL_MS[key.interval]));
}

/** Una llamada a `getKlines`, para que el test compruebe qué se pidió. */
export interface KlinesCall {
  symbol: string;
  interval: Interval;
  startTime?: number;
  limit: number;
}

/** El adaptador falso más los mandos para el test. */
export interface FakeExchange extends ExchangeAdapter {
  /** Reemplaza las velas que devuelve el REST de una serie. */
  setRest(key: SeriesKey, candles: readonly Candle[]): void;
  /** Agrega velas al REST (el websocket no las recibe). */
  addRest(key: SeriesKey, candles: readonly Candle[]): void;
  /** El websocket entrega una vela cerrada. */
  fire(candle: Candle): void;
  /** Se corta el websocket (`onDown`). */
  cut(reason?: string): void;
  /** El websocket vuelve (`onOpen({ reconnect: true })`). */
  reconnect(): void;
  /** Hace fallar los próximos `times` pedidos de velas. */
  failKlines(times: number): void;
  /** Se llama dentro de cada `getKlines`, antes de responder (para disparar velas "durante el relleno"). */
  duringKlines: ((call: KlinesCall) => void) | null;
  readonly klinesCalls: KlinesCall[];
  readonly subscribed: SeriesKey[][];
  readonly closed: boolean;
}

/** Crea el adaptador falso. Las series del REST arrancan vacías. */
export function createFakeExchange(): FakeExchange {
  const rest = new Map<string, Candle[]>();
  const klinesCalls: KlinesCall[] = [];
  const subscribed: SeriesKey[][] = [];
  let handlers: KlineHandlers | null = null;
  let closed = false;
  let failures = 0;

  function restOf(key: SeriesKey): Candle[] {
    return rest.get(seriesId(key)) ?? [];
  }

  function activeHandlers(): KlineHandlers {
    if (handlers === null) throw new Error('fake-exchange: nadie se suscribió todavía');
    return handlers;
  }

  const fake: FakeExchange = {
    setRest: (key, candles) => void rest.set(seriesId(key), [...candles]),
    addRest: (key, candles) => void rest.set(seriesId(key), [...restOf(key), ...candles]),
    fire: (candle) => activeHandlers().onCandle(candle),
    cut: (reason = 'corte de prueba') => activeHandlers().onDown(reason),
    reconnect: () => activeHandlers().onOpen({ reconnect: true }),
    failKlines: (times) => {
      failures = times;
    },
    duringKlines: null,
    klinesCalls,
    subscribed,
    get closed() {
      return closed;
    },

    getExchangeInfo(symbols) {
      const raw = readFixture<{ symbols: { symbol: string; filters: RawFilter[] }[] }>('exchangeInfo.json');
      const result = new Map<string, SymbolFilters>();
      for (const symbol of symbols) {
        const entry = raw.symbols.find((s) => s.symbol === symbol);
        if (entry === undefined) return Promise.reject(new Error(`par inexistente: ${symbol}`));
        const price = entry.filters.find((f) => f.filterType === 'PRICE_FILTER');
        const lot = entry.filters.find((f) => f.filterType === 'LOT_SIZE');
        const notional = entry.filters.find((f) => f.filterType === 'MIN_NOTIONAL');
        const tick = price?.tickSize ?? '0';
        const step = lot?.stepSize ?? '0';
        result.set(symbol, {
          symbol,
          tickSize: Number(tick),
          tickDecimals: decimals(tick),
          stepSize: Number(step),
          stepDecimals: decimals(step),
          minQty: Number(lot?.minQty ?? '0'),
          minNotional: Number(notional?.notional ?? '0'),
        });
      }
      return Promise.resolve(result);
    },

    getFunding(symbols) {
      const raw = readFixture<
        { symbol: string; markPrice: string; lastFundingRate: string; nextFundingTime: number; time: number }[]
      >('premiumIndex.json');
      const result = new Map<string, Funding>();
      for (const entry of raw.filter((r) => symbols.includes(r.symbol))) {
        result.set(entry.symbol, {
          symbol: entry.symbol,
          markPrice: Number(entry.markPrice),
          lastFundingRate: Number(entry.lastFundingRate),
          nextFundingTime: entry.nextFundingTime,
          time: entry.time,
        });
      }
      return Promise.resolve(result);
    },

    getFundingRateHistory(symbol, { startTime, endTime, limit }) {
      const raw = readFixture<{ symbol: string; fundingTime: number; fundingRate: string; markPrice: string }[]>(
        'fundingRate-SOLUSDT.json',
      );
      const rows = raw
        .filter((r) => r.symbol === symbol && r.fundingTime >= startTime && r.fundingTime <= endTime)
        .slice(0, limit)
        .map((r): FundingRateRow => ({
          symbol: r.symbol,
          fundingTime: r.fundingTime,
          fundingRate: Number(r.fundingRate),
          markPrice: r.markPrice === '' ? null : Number(r.markPrice),
        }));
      return Promise.resolve(rows);
    },

    async getKlines(symbol, interval, opts) {
      const call: KlinesCall = { symbol, interval, limit: opts.limit, ...(opts.startTime === undefined ? {} : { startTime: opts.startTime }) };
      klinesCalls.push(call);
      fake.duringKlines?.(call);
      await Promise.resolve();
      if (failures > 0) {
        failures -= 1;
        throw new Error('fallo de prueba del REST');
      }
      const all = restOf({ symbol, interval });
      if (opts.startTime === undefined) return all.slice(-opts.limit);
      const startTime = opts.startTime;
      return all.filter((c) => c.openTime >= startTime).slice(0, opts.limit);
    },

    subscribeKlines(series, newHandlers) {
      handlers = newHandlers;
      subscribed.push([...series]);
      const subscription: KlineSubscription = {
        status: () => ({ state: closed ? 'down' : 'open', lastMessageAt: null, downSince: null }),
        close: () => {
          closed = true;
          return Promise.resolve();
        },
      };
      return subscription;
    },
  };
  return fake;
}
