// Prueba el cliente REST con un cliente del SDK falso y las fixtures de tests/fixtures/binance/ (sin red).
import { readFileSync } from 'node:fs';
import { readdirSync } from 'node:fs';
import {
  BadRequestError,
  ForbiddenError,
  NetworkError,
  NotFoundError,
  RateLimitBanError,
  ServerError,
  TooManyRequestsError,
  UnauthorizedError,
} from '@binance/derivatives-trading-usds-futures';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultMarketConfig, type MarketConfig } from '../config/market.js';
import { backoffDelay, createBinanceRest, type BinanceReadClient } from './rest.js';
import { createWeightGate, type WeightGate } from './weight-gate.js';

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../../tests/fixtures/binance/${name}`, import.meta.url), 'utf8'));
}

/** Respuesta del SDK con `data` ya parseado (lo único que se simula es la red). */
function res(data: unknown, usedWeight?: number, headers: Record<string, string> = {}) {
  return {
    // `never` es asignable a cualquier tipo de respuesta del SDK: la validación real es la de Zod.
    data: () => Promise.resolve(data as never),
    status: 200,
    headers,
    rateLimits:
      usedWeight === undefined
        ? []
        : [{ rateLimitType: 'REQUEST_WEIGHT' as const, interval: 'MINUTE' as const, intervalNum: 1, count: usedWeight }],
  };
}

const NOW = 1_765_242_000_000; // la 5.ª vela de la fixture (4h) sigue abierta; las 4 primeras están cerradas
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
});

function setup(
  client: Partial<BinanceReadClient>,
  gate?: WeightGate,
  extra: { now?: number; measured?: boolean; config?: Partial<MarketConfig>; random?: () => number } = {},
) {
  const mocks = { acquire: vi.fn<WeightGate['acquire']>(() => Promise.resolve()), update: vi.fn(), ban: vi.fn(), setLimit: vi.fn() };
  const fakeGate: WeightGate = gate ?? mocks;
  const sleep = vi.fn(() => Promise.resolve());
  const rest = createBinanceRest({
    client: client as BinanceReadClient,
    clock: { now: () => extra.now ?? NOW, sync: () => Promise.resolve(0), offsetMs: 0, measured: extra.measured ?? true },
    gate: fakeGate,
    logger,
    config: { ...defaultMarketConfig, restMaxRetries: 2, ...extra.config },
    sleep,
    random: extra.random ?? (() => 1),
  });
  return { rest, mocks, sleep };
}

describe('backoffDelay', () => {
  it('crece al doble, con tope y variación del 50 % al 100 %', () => {
    expect(backoffDelay(0, 1000, 60_000, () => 1)).toBe(1000);
    expect(backoffDelay(3, 1000, 60_000, () => 1)).toBe(8000);
    expect(backoffDelay(10, 1000, 60_000, () => 1)).toBe(60_000);
    expect(backoffDelay(3, 1000, 60_000, () => 0)).toBe(4000);
  });
});

describe('getServerTime', () => {
  it('devuelve la hora del servidor', async () => {
    const { rest } = setup({ checkServerTime: () => Promise.resolve(res({ serverTime: 123 })) });
    expect(await rest.getServerTime()).toBe(123);
  });

  it('rechaza una respuesta mal formada', async () => {
    const { rest } = setup({ checkServerTime: () => Promise.resolve(res({ serverTime: 'hoy' })) });
    await expect(rest.getServerTime()).rejects.toThrow();
  });
});

describe('getExchangeInfo', () => {
  it('convierte filtros y decimales del texto', async () => {
    const { rest } = setup({ exchangeInformation: () => Promise.resolve(res(fixture('exchangeInfo.json'))) });
    const info = await rest.getExchangeInfo(['SOLUSDT', 'NEARUSDT']);
    expect(info.get('SOLUSDT')).toEqual({
      symbol: 'SOLUSDT',
      tickSize: 0.01,
      tickDecimals: 2,
      stepSize: 0.01,
      stepDecimals: 2,
      minQty: 0.01,
      minNotional: 5,
    });
    expect(info.get('NEARUSDT')).toMatchObject({ tickSize: 0.001, tickDecimals: 3, stepSize: 1, stepDecimals: 0 });
  });

  it('falla nombrando el par si no existe', async () => {
    const { rest } = setup({ exchangeInformation: () => Promise.resolve(res(fixture('exchangeInfo.json'))) });
    await expect(rest.getExchangeInfo(['DOGEUSDT'])).rejects.toThrow(/DOGEUSDT/);
  });

  it('falla nombrando el par si no está en TRADING', async () => {
    const raw = fixture('exchangeInfo.json') as { symbols: { status: string }[] };
    const first = raw.symbols[0];
    if (first === undefined) throw new Error('fixture vacía');
    first.status = 'SETTLING';
    const { rest } = setup({ exchangeInformation: () => Promise.resolve(res(raw)) });
    await expect(rest.getExchangeInfo(['SOLUSDT'])).rejects.toThrow(/SOLUSDT.*TRADING/);
  });

  it('avisa y usa el límite de Binance si difiere del configurado', async () => {
    const raw = fixture('exchangeInfo.json') as { rateLimits: { limit: number }[] };
    const first = raw.rateLimits[0];
    if (first === undefined) throw new Error('fixture vacía');
    first.limit = 6000;
    const { rest, mocks } = setup({ exchangeInformation: () => Promise.resolve(res(raw)) });
    await rest.getExchangeInfo(['SOLUSDT']);
    expect(mocks.setLimit).toHaveBeenCalledWith(6000);
  });
});

describe('getKlines', () => {
  it('convierte a números y descarta la vela abierta según el reloj corregido', async () => {
    const klineCandlestickData = vi.fn(() => Promise.resolve(res(fixture('klines-SOLUSDT-4h.json'))));
    const { rest, mocks } = setup({ klineCandlestickData });
    const candles = await rest.getKlines('SOLUSDT', '4h', { limit: 1000 });
    expect(candles).toHaveLength(4);
    expect(candles[0]).toMatchObject({ symbol: 'SOLUSDT', interval: '4h', open: 130, high: 131.5, low: 129, close: 130.5, trades: 4321 });
    expect(candles.map((c) => c.openTime)).toEqual([...candles.map((c) => c.openTime)].sort((a, b) => a - b));
    expect(mocks.acquire).toHaveBeenCalledWith(5);
  });

  it('rechaza una fila mal formada', async () => {
    const { rest } = setup({ klineCandlestickData: () => Promise.resolve(res([[1, 'x']])) });
    await expect(rest.getKlines('SOLUSDT', '4h', { limit: 10 })).rejects.toThrow();
  });
});

describe('getFunding', () => {
  it('filtra los pares pedidos y convierte a números', async () => {
    const { rest, mocks } = setup({ markPrice: () => Promise.resolve(res(fixture('premiumIndex.json'))) });
    const funding = await rest.getFunding(['SOLUSDT']);
    expect([...funding.keys()]).toEqual(['SOLUSDT']);
    expect(funding.get('SOLUSDT')).toEqual({
      symbol: 'SOLUSDT',
      markPrice: 132.41,
      lastFundingRate: 0.0001,
      nextFundingTime: 1_765_267_200_000,
      time: 1_765_238_400_000,
    });
    expect(mocks.acquire).toHaveBeenCalledWith(10);
  });

  it('falla nombrando el par que falta', async () => {
    const { rest } = setup({ markPrice: () => Promise.resolve(res(fixture('premiumIndex.json'))) });
    await expect(rest.getFunding(['DOGEUSDT'])).rejects.toThrow(/DOGEUSDT/);
  });
});

describe('reintentos y límites', () => {
  it('reintenta 5xx y red con backoff y termina bien', async () => {
    const checkServerTime = vi
      .fn<BinanceReadClient['checkServerTime']>()
      .mockRejectedValueOnce(new ServerError('x', 503))
      .mockRejectedValueOnce(new NetworkError('x'))
      .mockResolvedValue(res({ serverTime: 7 }));
    const { rest, sleep } = setup({ checkServerTime });
    expect(await rest.getServerTime()).toBe(7);
    expect(checkServerTime).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[1000], [2000]]);
  });

  it('se rinde después de restMaxRetries', async () => {
    const checkServerTime = vi.fn<BinanceReadClient['checkServerTime']>().mockRejectedValue(new ServerError('x', 500));
    const { rest } = setup({ checkServerTime });
    await expect(rest.getServerTime()).rejects.toThrow(/time falló/);
    expect(checkServerTime).toHaveBeenCalledTimes(3);
  });

  it('no reintenta un 400', async () => {
    const checkServerTime = vi.fn<BinanceReadClient['checkServerTime']>().mockRejectedValue(new BadRequestError('x'));
    const { rest } = setup({ checkServerTime });
    await expect(rest.getServerTime()).rejects.toThrow();
    expect(checkServerTime).toHaveBeenCalledTimes(1);
  });

  it.each([
    [429, new TooManyRequestsError('x')],
    [418, new RateLimitBanError('x')],
  ])('un %i registra el baneo y reintenta, contando en restMaxRetries', async (status, error) => {
    const checkServerTime = vi
      .fn<BinanceReadClient['checkServerTime']>()
      .mockRejectedValueOnce(error)
      .mockResolvedValue(res({ serverTime: 9 }));
    const { rest, mocks } = setup({ checkServerTime });
    expect(await rest.getServerTime()).toBe(9);
    expect(checkServerTime).toHaveBeenCalledTimes(2);
    expect(mocks.ban).toHaveBeenCalledWith(status, undefined);
  });

  it('informa el peso usado a la puerta y esta frena al 60 %', async () => {
    let now = 0;
    const waits: number[] = [];
    const gate = createWeightGate({
      now: () => now,
      logger,
      weightLimit1m: 100,
      weightSoftRatio: 0.6,
      rateLimitFallbackMs: 60_000,
      sleep: (ms) => {
        waits.push(ms);
        now += ms;
        return Promise.resolve();
      },
    });
    const { rest } = setup({ checkServerTime: () => Promise.resolve(res({ serverTime: 1 }, 60)) }, gate);
    await rest.getServerTime(); // Binance dice 60 usados
    await rest.getServerTime(); // 60 + 1 pasa del umbral (60): espera al próximo minuto
    expect(waits).toEqual([60_000]);
  });
});

// ---------------------------------------------------------------------------------------------
// Bordes: conversión de filtros, respuestas mal formadas, costos, peso usado, reintentos y regla 1.
// ---------------------------------------------------------------------------------------------

type FilterOverrides = { tick?: string; step?: string; minQty?: string; notional?: string };

function filtersOf(over: FilterOverrides = {}) {
  return [
    { filterType: 'PRICE_FILTER', tickSize: over.tick ?? '0.0100' },
    { filterType: 'LOT_SIZE', minQty: over.minQty ?? '0.01', stepSize: over.step ?? '0.01' },
    { filterType: 'MIN_NOTIONAL', notional: over.notional ?? '5' },
  ];
}

function symbolRaw(symbol: string, over: Record<string, unknown> = {}) {
  return { symbol, status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT', filters: filtersOf(), ...over };
}

function exchangeInfo(...symbols: Record<string, unknown>[]) {
  return { rateLimits: [], symbols };
}

function infoClient(raw: unknown) {
  return { exchangeInformation: () => Promise.resolve(res(raw)) };
}

describe('getExchangeInfo: decimales y filtros', () => {
  it.each([
    ['0.0010', 3],
    ['1', 0],
    ['1.000', 0],
    ['0.00001', 5],
    ['10', 0],
    ['0.5', 1],
    ['1.50000000', 1],
  ])('el texto "%s" da %i decimales', async (text, decimals) => {
    const { rest } = setup(infoClient(exchangeInfo(symbolRaw('SOLUSDT', { filters: filtersOf({ tick: text, step: text }) }))));
    const info = (await rest.getExchangeInfo(['SOLUSDT'])).get('SOLUSDT');
    expect(info?.tickDecimals).toBe(decimals);
    expect(info?.stepDecimals).toBe(decimals);
    expect(info?.tickSize).toBe(Number(text));
  });

  it('convierte minQty y minNotional a número', async () => {
    const { rest } = setup(infoClient(exchangeInfo(symbolRaw('SOLUSDT', { filters: filtersOf({ minQty: '0.001', notional: '5.5' }) }))));
    const info = (await rest.getExchangeInfo(['SOLUSDT'])).get('SOLUSDT');
    expect(info).toMatchObject({ minQty: 0.001, minNotional: 5.5 });
  });

  it.each([
    ['no está en TRADING', { status: 'BREAK' }],
    ['no es perpetuo', { contractType: 'CURRENT_QUARTER' }],
    ['no cotiza en USDT', { quoteAsset: 'USDC' }],
  ])('rechaza un par que %s y nombra el par', async (_name, over) => {
    const { rest } = setup(infoClient(exchangeInfo(symbolRaw('SOLUSDT', over))));
    await expect(rest.getExchangeInfo(['SOLUSDT'])).rejects.toThrow(/SOLUSDT/);
  });

  it.each(['PRICE_FILTER', 'LOT_SIZE', 'MIN_NOTIONAL'])('falla nombrando el par si falta el filtro %s', async (filterType) => {
    const filters = filtersOf().filter((f) => f.filterType !== filterType);
    const { rest } = setup(infoClient(exchangeInfo(symbolRaw('SOLUSDT', { filters }))));
    await expect(rest.getExchangeInfo(['SOLUSDT'])).rejects.toThrow(/SOLUSDT/);
  });

  it('falla nombrando el par si LOT_SIZE no trae minQty', async () => {
    const filters = [filtersOf()[0], { filterType: 'LOT_SIZE', stepSize: '0.01' }, filtersOf()[2]];
    const { rest } = setup(infoClient(exchangeInfo(symbolRaw('SOLUSDT', { filters }))));
    await expect(rest.getExchangeInfo(['SOLUSDT'])).rejects.toThrow(/SOLUSDT/);
  });

  it.each([
    ['tickSize no numérico', { tick: 'abc' }],
    ['stepSize no numérico', { step: 'abc' }],
    ['minQty no numérico', { minQty: 'abc' }],
    ['minNotional vacío', { notional: '' }],
    ['tickSize en cero', { tick: '0' }],
    ['stepSize en cero', { step: '0.00000000' }],
  ])('rechaza un filtro con %s (nunca devuelve NaN ni cero para redondear)', async (_name, over: FilterOverrides) => {
    const { rest } = setup(infoClient(exchangeInfo(symbolRaw('SOLUSDT', { filters: filtersOf(over) }))));
    await expect(rest.getExchangeInfo(['SOLUSDT'])).rejects.toThrow();
  });

  it.each([
    ['sin symbols', { rateLimits: [] }],
    ['symbols no es lista', { symbols: 'SOLUSDT' }],
    ['null', null],
    ['lista vacía', []],
  ])('rechaza una respuesta mal formada: %s', async (_name, raw) => {
    const { rest } = setup(infoClient(raw));
    await expect(rest.getExchangeInfo(['SOLUSDT'])).rejects.toThrow();
  });

  it('con varios pares nombra el que falla y conserva el orden pedido', async () => {
    const raw = exchangeInfo(symbolRaw('SOLUSDT'), symbolRaw('XRPUSDT', { status: 'BREAK' }), symbolRaw('BNBUSDT'));
    const { rest } = setup(infoClient(raw));
    await expect(rest.getExchangeInfo(['SOLUSDT', 'XRPUSDT'])).rejects.toThrow(/XRPUSDT/);
    const ok = await rest.getExchangeInfo(['BNBUSDT', 'SOLUSDT']);
    expect([...ok.keys()]).toEqual(['BNBUSDT', 'SOLUSDT']);
  });

  it('con una lista de pares vacía devuelve un mapa vacío', async () => {
    const { rest } = setup(infoClient(exchangeInfo(symbolRaw('SOLUSDT'))));
    expect((await rest.getExchangeInfo([])).size).toBe(0);
  });

  it('no avisa ni cambia el límite si Binance dice el mismo valor', async () => {
    const raw = { rateLimits: [{ rateLimitType: 'REQUEST_WEIGHT', interval: 'MINUTE', intervalNum: 1, limit: 2400 }], symbols: [symbolRaw('SOLUSDT')] };
    const { rest, mocks } = setup(infoClient(raw));
    await rest.getExchangeInfo(['SOLUSDT']);
    expect(mocks.setLimit).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('registra weight_limit_differs con los dos valores cuando el límite es otro', async () => {
    const raw = { rateLimits: [{ rateLimitType: 'REQUEST_WEIGHT', interval: 'MINUTE', intervalNum: 1, limit: 1200 }], symbols: [symbolRaw('SOLUSDT')] };
    const { rest, mocks } = setup(infoClient(raw));
    await rest.getExchangeInfo(['SOLUSDT']);
    expect(logger.warn).toHaveBeenCalledWith({ configured: 2400, binance: 1200 }, 'weight_limit_differs');
    expect(mocks.setLimit).toHaveBeenCalledWith(1200);
  });

  it('ignora los límites que no son de peso por minuto (ORDERS)', async () => {
    const raw = { rateLimits: [{ rateLimitType: 'ORDERS', interval: 'MINUTE', intervalNum: 1, limit: 1200 }], symbols: [symbolRaw('SOLUSDT')] };
    const { rest, mocks } = setup(infoClient(raw));
    await rest.getExchangeInfo(['SOLUSDT']);
    expect(mocks.setLimit).not.toHaveBeenCalled();
  });

  it('pide exchangeInfo con costo 1', async () => {
    const { rest, mocks } = setup(infoClient(exchangeInfo(symbolRaw('SOLUSDT'))));
    await rest.getExchangeInfo(['SOLUSDT']);
    expect(mocks.acquire).toHaveBeenCalledWith(1);
  });
});

describe('getServerTime: bordes', () => {
  it.each([
    ['sin el campo', {}],
    ['null', null],
    ['como texto numérico', { serverTime: '1700000000000' }],
    ['como null', { serverTime: null }],
  ])('rechaza serverTime %s', async (_name, data) => {
    const { rest } = setup({ checkServerTime: () => Promise.resolve(res(data)) });
    await expect(rest.getServerTime()).rejects.toThrow();
  });

  it('pide la hora con costo 1', async () => {
    const { rest, mocks } = setup({ checkServerTime: () => Promise.resolve(res({ serverTime: 5 })) });
    await rest.getServerTime();
    expect(mocks.acquire).toHaveBeenCalledWith(1);
  });
});

/** Fila de kline en el formato crudo de Binance. */
function row(openTime: number, closeTime: number, over: Partial<Record<number, unknown>> = {}) {
  const base: unknown[] = [openTime, '10.5', '11', '10', '10.8', '100', closeTime, '1080', 77, '50', '540', '0'];
  for (const [index, value] of Object.entries(over)) base[Number(index)] = value;
  return base;
}

describe('getKlines: bordes', () => {
  const H = 3_600_000;
  const MARGIN = defaultMarketConfig.clockMaxRttMs / 2;

  it('descarta la vela con closeTime igual al reloj y deja la anterior', async () => {
    const rows = [row(0, H - 1), row(H, 2 * H - 1), row(2 * H, 3 * H - 1)];
    const { rest } = setup({ klineCandlestickData: () => Promise.resolve(res(rows)) }, undefined, { now: 2 * H - 1 });
    const candles = await rest.getKlines('SOLUSDT', '1h', { limit: 3 });
    expect(candles.map((c) => c.openTime)).toEqual([0]);
  });

  it('descarta toda fila cuyo openTime + intervalo supera el reloj, aunque su closeTime diga que cerró', async () => {
    const rows = [row(0, H - 1), row(H, H + 1)]; // la segunda trae un closeTime inconsistente
    const { rest } = setup({ klineCandlestickData: () => Promise.resolve(res(rows)) }, undefined, { now: 2 * H + MARGIN - 1 });
    const candles = await rest.getKlines('SOLUSDT', '1h', { limit: 2 });
    expect(candles.map((c) => c.openTime)).toEqual([0]);
  });

  it('getServerTimeRaw es un pedido directo: no pasa por la puerta ni se reintenta', async () => {
    const checkServerTime = vi.fn<BinanceReadClient['checkServerTime']>().mockRejectedValue(new ServerError('x', 503));
    const { rest, mocks } = setup({ checkServerTime });
    await expect(rest.getServerTimeRaw()).rejects.toThrow();
    expect(checkServerTime).toHaveBeenCalledTimes(1);
    expect(mocks.acquire).not.toHaveBeenCalled();
  });

  it('getServerTimeRaw registra el ban de un 418 en la puerta (con su plazo) y relanza el error', async () => {
    const error = new RateLimitBanError(`Way too many requests; IP banned until ${NOW + 600_000}.`);
    const { rest, mocks } = setup({ checkServerTime: vi.fn<BinanceReadClient['checkServerTime']>().mockRejectedValue(error) });
    await expect(rest.getServerTimeRaw()).rejects.toBe(error);
    expect(mocks.ban).toHaveBeenCalledWith(418, 600_000);
  });

  it('un "banned until" que ya parece pasado (reloj adelantado) espera rateLimitFallbackMs, no 0', async () => {
    const error = new RateLimitBanError(`Way too many requests; IP banned until ${NOW - 900_000}.`);
    const checkServerTime = vi.fn<BinanceReadClient['checkServerTime']>().mockRejectedValueOnce(error).mockResolvedValue(res({ serverTime: 9 }));
    const { rest, mocks } = setup({ checkServerTime });
    await rest.getServerTime();
    expect(mocks.ban).toHaveBeenCalledWith(418, defaultMarketConfig.rateLimitFallbackMs);
  });

  it('sin ninguna medición válida del reloj descarta siempre la fila más nueva (la que puede estar abierta)', async () => {
    // Reloj local adelantado 2 s y sin corregir: faltan 500 ms reales para cerrar la 2.ª vela, pero el reloj ya pasó el margen.
    const rows = [row(0, H - 1), row(H, 2 * H - 1)];
    const client = { klineCandlestickData: () => Promise.resolve(res(rows)) };
    const now = 2 * H + MARGIN + 1_500;
    const unmeasured = await setup(client, undefined, { now, measured: false }).rest.getKlines('SOLUSDT', '1h', { limit: 2 });
    expect(unmeasured.map((c) => c.openTime)).toEqual([0]);
  });

  it('después de una medición válida la última vela cerrada entra', async () => {
    const rows = [row(0, H - 1), row(H, 2 * H - 1)];
    const client = { klineCandlestickData: () => Promise.resolve(res(rows)) };
    const measured = await setup(client, undefined, { now: 2 * H + MARGIN, measured: true }).rest.getKlines('SOLUSDT', '1h', { limit: 2 });
    expect(measured.map((c) => c.openTime)).toEqual([0, H]);
  });

  it('waitForGate pasa por la puerta sin gastar peso', async () => {
    const { rest, mocks } = setup({});
    await rest.waitForGate();
    expect(mocks.acquire).toHaveBeenCalledWith(0);
  });

  it('con closeTime una unidad menor que el reloj la vela cuenta como cerrada', async () => {
    const rows = [row(0, H - 1), row(H, 2 * H - 1)];
    const { rest } = setup({ klineCandlestickData: () => Promise.resolve(res(rows)) }, undefined, { now: 2 * H + MARGIN });
    const candles = await rest.getKlines('SOLUSDT', '1h', { limit: 2 });
    expect(candles.map((c) => c.openTime)).toEqual([0, H]);
  });

  it('regla 4 con el margen del reloj: una vela a la que le faltan 501 ms reales no entra', async () => {
    // Medición aceptada con RTT 1999 ms: el reloj puede adelantarse 999,5 ms. La hora reportada pasa del cierre, la real no.
    const rows = [row(0, H - 1)];
    const client = { klineCandlestickData: () => Promise.resolve(res(rows)) };
    const early = await setup(client, undefined, { now: H + 499 }).rest.getKlines('SOLUSDT', '1h', { limit: 1 });
    const ok = await setup(client, undefined, { now: H + MARGIN }).rest.getKlines('SOLUSDT', '1h', { limit: 1 });
    expect(early).toEqual([]);
    expect(ok).toHaveLength(1);
  });

  it('el margen sale de clockMaxRttMs', async () => {
    const rows = [row(0, H - 1)];
    const client = { klineCandlestickData: () => Promise.resolve(res(rows)) };
    const config = { clockMaxRttMs: 10_000 };
    expect(await setup(client, undefined, { now: H + 4_999, config }).rest.getKlines('SOLUSDT', '1h', { limit: 1 })).toEqual([]);
    expect(await setup(client, undefined, { now: H + 5_000, config }).rest.getKlines('SOLUSDT', '1h', { limit: 1 })).toHaveLength(1);
  });

  it('usa el reloj corregido: el mismo dato pasa de abierta a cerrada según el reloj', async () => {
    const rows = [row(0, H - 1)];
    const client = { klineCandlestickData: () => Promise.resolve(res(rows)) };
    const early = await setup(client, undefined, { now: H - 2 }).rest.getKlines('SOLUSDT', '1h', { limit: 1 });
    const late = await setup(client, undefined, { now: H + 11 * 60_000 }).rest.getKlines('SOLUSDT', '1h', { limit: 1 });
    expect(early).toEqual([]);
    expect(late).toHaveLength(1);
  });

  it('si todas las velas siguen abiertas o no hay ninguna devuelve una lista vacía', async () => {
    const open = setup({ klineCandlestickData: () => Promise.resolve(res([row(H, 2 * H - 1)])) }, undefined, { now: H });
    expect(await open.rest.getKlines('SOLUSDT', '1h', { limit: 1 })).toEqual([]);
    const none = setup({ klineCandlestickData: () => Promise.resolve(res([])) });
    expect(await none.rest.getKlines('SOLUSDT', '1h', { limit: 1 })).toEqual([]);
  });

  it('conserva el orden ascendente que entrega Binance y convierte todos los campos', async () => {
    const rows = [row(0, H - 1), row(H, 2 * H - 1), row(2 * H, 3 * H - 1)];
    const { rest } = setup({ klineCandlestickData: () => Promise.resolve(res(rows)) }, undefined, { now: 10 * H });
    const candles = await rest.getKlines('SOLUSDT', '1h', { limit: 3 });
    expect(candles.map((c) => c.openTime)).toEqual([0, H, 2 * H]);
    expect(candles[1]).toEqual({
      symbol: 'SOLUSDT',
      interval: '1h',
      openTime: H,
      closeTime: 2 * H - 1,
      open: 10.5,
      high: 11,
      low: 10,
      close: 10.8,
      volume: 100,
      quoteVolume: 1080,
      trades: 77,
    });
  });

  it.each(['15m', '1h', '4h'] as const)('pide al SDK el símbolo, la temporalidad %s, startTime y limit', async (interval) => {
    const klineCandlestickData = vi.fn(() => Promise.resolve(res([])));
    const { rest } = setup({ klineCandlestickData });
    await rest.getKlines('NEARUSDT', interval, { startTime: 123_000, limit: 50 });
    expect(klineCandlestickData).toHaveBeenCalledWith({ symbol: 'NEARUSDT', interval, startTime: 123_000, limit: 50 });
  });

  it('sin startTime no manda uno inventado', async () => {
    const klineCandlestickData = vi.fn(() => Promise.resolve(res([])));
    const { rest } = setup({ klineCandlestickData });
    await rest.getKlines('SOLUSDT', '1h', { limit: 10 });
    expect(klineCandlestickData).toHaveBeenCalledWith(expect.objectContaining({ startTime: undefined, limit: 10 }));
  });

  it.each([
    [1, 1],
    [99, 1],
    [100, 2],
    [499, 2],
    [500, 5],
    [1000, 5],
    [1001, 10],
    [1500, 10],
  ])('con limit %i reserva peso %i', async (limit, cost) => {
    const { rest, mocks } = setup({ klineCandlestickData: () => Promise.resolve(res([])) });
    await rest.getKlines('SOLUSDT', '1h', { limit });
    expect(mocks.acquire).toHaveBeenCalledWith(cost);
  });

  it.each([
    ['fila corta (sin trades)', [row(0, 1).slice(0, 8)]],
    ['fila vacía', [[]]],
    ['precio no numérico', [row(0, 1, { 1: 'abc' })]],
    ['precio vacío', [row(0, 1, { 2: '' })]],
    ['openTime como texto', [row(0, 1, { 0: '0' })]],
    ['closeTime nulo', [row(0, 1, { 6: null })]],
    ['la respuesta no es una lista', { code: -1121 }],
    ['null', null],
  ])('rechaza una respuesta mal formada: %s', async (_name, data) => {
    const { rest } = setup({ klineCandlestickData: () => Promise.resolve(res(data)) });
    await expect(rest.getKlines('SOLUSDT', '1h', { limit: 10 })).rejects.toThrow();
  });

  it('una fila mala entre filas buenas hace fallar todo el pedido (nada a medias)', async () => {
    const { rest } = setup({ klineCandlestickData: () => Promise.resolve(res([row(0, 1), row(1, 2, { 1: 'x' })])) }, undefined, { now: 10 });
    await expect(rest.getKlines('SOLUSDT', '1h', { limit: 10 })).rejects.toThrow();
  });
});

describe('getFunding: bordes', () => {
  const premium = (symbol: string, over: Record<string, unknown> = {}) => ({
    symbol,
    markPrice: '100.5',
    lastFundingRate: '-0.00012345',
    nextFundingTime: 2000,
    time: 1000,
    ...over,
  });

  it('convierte una tasa negativa y devuelve varios pares en el orden pedido', async () => {
    const { rest } = setup({ markPrice: () => Promise.resolve(res([premium('SOLUSDT'), premium('XRPUSDT')])) });
    const funding = await rest.getFunding(['XRPUSDT', 'SOLUSDT']);
    expect([...funding.keys()]).toEqual(['XRPUSDT', 'SOLUSDT']);
    expect(funding.get('SOLUSDT')).toEqual({ symbol: 'SOLUSDT', markPrice: 100.5, lastFundingRate: -0.00012345, nextFundingTime: 2000, time: 1000 });
  });

  it('pide todos los pares en una sola llamada sin símbolo', async () => {
    const markPrice = vi.fn(() => Promise.resolve(res([premium('SOLUSDT')])));
    const { rest } = setup({ markPrice });
    await rest.getFunding(['SOLUSDT']);
    expect(markPrice).toHaveBeenCalledTimes(1);
    expect(markPrice).toHaveBeenCalledWith();
  });

  it('un par que no se pidió y viene mal formado no rompe el resultado', async () => {
    const data = [premium('SOLUSDT'), { symbol: 'BTCUSDT', markPrice: 'N/A' }];
    const { rest } = setup({ markPrice: () => Promise.resolve(res(data)) });
    expect((await rest.getFunding(['SOLUSDT'])).get('SOLUSDT')?.markPrice).toBe(100.5);
  });

  it.each([
    ['markPrice no numérico', { markPrice: 'abc' }],
    ['lastFundingRate vacío', { lastFundingRate: '' }],
    ['sin nextFundingTime', { nextFundingTime: undefined }],
    ['time como texto', { time: '1000' }],
  ])('rechaza el par pedido con %s', async (_name, over) => {
    const { rest } = setup({ markPrice: () => Promise.resolve(res([premium('SOLUSDT', over)])) });
    await expect(rest.getFunding(['SOLUSDT'])).rejects.toThrow();
  });

  it.each([
    ['un objeto en vez de lista', { symbol: 'SOLUSDT' }],
    ['null', null],
  ])('rechaza una respuesta que es %s', async (_name, data) => {
    const { rest } = setup({ markPrice: () => Promise.resolve(res(data)) });
    await expect(rest.getFunding(['SOLUSDT'])).rejects.toThrow();
  });

  it('con una lista de pares vacía devuelve un mapa vacío', async () => {
    const { rest } = setup({ markPrice: () => Promise.resolve(res([])) });
    expect((await rest.getFunding([])).size).toBe(0);
  });
});

describe('getFundingRateHistory', () => {
  const OPTS = { startTime: 1_700_000_000_000, endTime: 1_700_200_000_000, limit: 1000 };
  const raw = (over: Record<string, unknown> = {}) => ({
    symbol: 'SOLUSDT',
    fundingTime: 1_700_028_800_000,
    fundingRate: '-0.00005230',
    markPrice: '62.15000000',
    ...over,
  });
  const clientOf = (data: unknown) => ({ getFundingRateHistory: vi.fn(() => Promise.resolve(res(data))) });

  it('convierte el texto a números, conserva la tasa negativa y el orden de Binance', async () => {
    const { rest } = setup(clientOf(fixture('fundingRate-SOLUSDT.json')));
    const rows = await rest.getFundingRateHistory('SOLUSDT', OPTS);
    expect(rows).toHaveLength(5);
    expect(rows[1]).toEqual({ symbol: 'SOLUSDT', fundingTime: 1_700_028_800_000, fundingRate: -0.0000523, markPrice: 62.15 });
    expect(rows[3]?.fundingRate).toBe(0.000234);
    expect(rows.map((r) => r.fundingTime)).toEqual([1_700_000_000_000, 1_700_028_800_000, 1_700_057_600_000, 1_700_086_400_000, 1_700_115_200_000]);
  });

  it('un markPrice vacío es null, nunca 0', async () => {
    const { rest } = setup(clientOf(fixture('fundingRate-SOLUSDT.json')));
    const rows = await rest.getFundingRateHistory('SOLUSDT', OPTS);
    expect(rows[0]?.markPrice).toBeNull();
    expect(rows[0]?.fundingRate).toBe(0.0001);
  });

  it('con una lista vacía devuelve una lista vacía', async () => {
    const { rest } = setup(clientOf([]));
    expect(await rest.getFundingRateHistory('SOLUSDT', OPTS)).toEqual([]);
  });

  it('le pasa al SDK exactamente symbol, startTime, endTime y limit, y reserva peso 1', async () => {
    const client = clientOf([raw()]);
    const { rest, mocks } = setup(client);
    await rest.getFundingRateHistory('SOLUSDT', { startTime: 10, endTime: 20, limit: 500 });
    expect(client.getFundingRateHistory).toHaveBeenCalledTimes(1);
    expect(client.getFundingRateHistory).toHaveBeenCalledWith({ symbol: 'SOLUSDT', startTime: 10, endTime: 20, limit: 500 });
    expect(mocks.acquire).toHaveBeenCalledWith(1);
  });

  it.each([
    ['un objeto en vez de lista', { symbol: 'SOLUSDT' }],
    ['null', null],
    ['texto', 'hola'],
  ])('rechaza una respuesta que es %s', async (_name, data) => {
    const client = clientOf(data);
    const { rest, sleep } = setup(client);
    await expect(rest.getFundingRateHistory('SOLUSDT', OPTS)).rejects.toThrow();
    expect(client.getFundingRateHistory).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each([
    ['fundingTime como texto', { fundingTime: '1700000000000' }],
    ['fundingTime ausente', { fundingTime: undefined }],
    ['fundingRate no numérico', { fundingRate: 'abc' }],
    ['fundingRate vacío', { fundingRate: '' }],
    ['fundingRate como número', { fundingRate: 0.0001 }],
    ['markPrice no numérico', { markPrice: 'N/A' }],
    ['markPrice ausente', { markPrice: undefined }],
    ['markPrice null', { markPrice: null }],
    ['symbol ausente', { symbol: undefined }],
  ])('rechaza una fila con %s sin reintentar', async (_name, over) => {
    const client = clientOf([raw(), raw(over)]);
    const { rest, sleep } = setup(client);
    await expect(rest.getFundingRateHistory('SOLUSDT', OPTS)).rejects.toThrow();
    expect(client.getFundingRateHistory).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each([
    ['ServerError', new ServerError('x', 503)],
    ['NetworkError', new NetworkError('x')],
  ])('con %s reintenta hasta restMaxRetries y falla nombrando el endpoint', async (_name, error) => {
    const getFundingRateHistory = vi.fn<BinanceReadClient['getFundingRateHistory']>().mockRejectedValue(error);
    const { rest, sleep } = setup({ getFundingRateHistory });
    const failure = await rest.getFundingRateHistory('SOLUSDT', OPTS).catch((e: unknown) => e);
    expect((failure as Error).message).toMatch(/^Binance fundingRate SOLUSDT falló: /);
    expect((failure as Error).cause).toBe(error);
    expect(getFundingRateHistory).toHaveBeenCalledTimes(3); // 1 + restMaxRetries (2)
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'fundingRate SOLUSDT', attempt: 1 }), 'rest_retry');
  });

  it('un 400 falla en un solo intento, sin esperar', async () => {
    const getFundingRateHistory = vi.fn<BinanceReadClient['getFundingRateHistory']>().mockRejectedValue(new BadRequestError('x'));
    const { rest, sleep } = setup({ getFundingRateHistory });
    await expect(rest.getFundingRateHistory('SOLUSDT', OPTS)).rejects.toThrow(/Binance fundingRate SOLUSDT falló/);
    expect(getFundingRateHistory).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each([
    [429, new TooManyRequestsError('x')],
    [418, new RateLimitBanError('x')],
  ])('un %i avisa a la puerta y reintenta, y devuelve las filas', async (status, error) => {
    const getFundingRateHistory = vi
      .fn<BinanceReadClient['getFundingRateHistory']>()
      .mockRejectedValueOnce(error)
      .mockResolvedValue(res([raw()]));
    const { rest, mocks } = setup({ getFundingRateHistory });
    const rows = await rest.getFundingRateHistory('SOLUSDT', OPTS);
    expect(rows).toHaveLength(1);
    expect(getFundingRateHistory).toHaveBeenCalledTimes(2);
    expect(mocks.ban).toHaveBeenCalledWith(status, undefined);
  });
});

describe('peso usado que se le informa a la puerta', () => {
  const okTime = (response: ReturnType<typeof res>) => ({ checkServerTime: () => Promise.resolve(response) });
  const data = { serverTime: 1 };

  it('toma el peso de rateLimits (REQUEST_WEIGHT por minuto)', async () => {
    const { rest, mocks } = setup(okTime(res(data, 37)));
    await rest.getServerTime();
    expect(mocks.update).toHaveBeenCalledWith(37);
  });

  it('informa 0 cuando Binance dice 0 (no lo confunde con "sin dato")', async () => {
    const { rest, mocks } = setup(okTime(res(data, 0)));
    await rest.getServerTime();
    expect(mocks.update).toHaveBeenCalledWith(0);
  });

  it('sin rateLimits usa la cabecera x-mbx-used-weight-1m', async () => {
    const { rest, mocks } = setup(okTime(res(data, undefined, { 'x-mbx-used-weight-1m': '42' })));
    await rest.getServerTime();
    expect(mocks.update).toHaveBeenCalledWith(42);
  });

  it('ignora rateLimits de otro tipo y usa la cabecera', async () => {
    const other = [{ rateLimitType: 'ORDERS' as const, interval: 'MINUTE' as const, intervalNum: 1, count: 9 }];
    // `res` solo tipa REQUEST_WEIGHT; el `never` deja pasar el otro tipo (lo que se prueba es el valor real, 'ORDERS').
    const response = { ...res(data, undefined, { 'x-mbx-used-weight-1m': '42' }), rateLimits: other as never };
    const { rest, mocks } = setup(okTime(response));
    await rest.getServerTime();
    expect(mocks.update).toHaveBeenCalledWith(42);
  });

  it.each([
    ['sin cabecera ni rateLimits', {}],
    ['cabecera con basura', { 'x-mbx-used-weight-1m': 'abc' }],
    ['cabecera vacía', { 'x-mbx-used-weight-1m': '' }],
  ])('no inventa un peso: %s', async (_name, headers) => {
    const { rest, mocks } = setup(okTime(res(data, undefined, headers)));
    await rest.getServerTime();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('reserva el peso antes de mandar el pedido y lo informa después', async () => {
    const order: string[] = [];
    const checkServerTime = vi.fn(() => {
      order.push('send');
      return Promise.resolve(res(data, 5));
    });
    const { rest, mocks } = setup({ checkServerTime });
    mocks.acquire.mockImplementation(() => {
      order.push('acquire');
      return Promise.resolve();
    });
    mocks.update.mockImplementation(() => order.push('update'));
    await rest.getServerTime();
    expect(order).toEqual(['acquire', 'send', 'update']);
  });
});

describe('reintentos: bordes', () => {
  it.each([
    ['401', new UnauthorizedError('x')],
    ['403', new ForbiddenError('x')],
    ['404', new NotFoundError('x')],
  ])('no reintenta un %s', async (_name, error) => {
    const checkServerTime = vi.fn<BinanceReadClient['checkServerTime']>().mockRejectedValue(error);
    const { rest, sleep, mocks } = setup({ checkServerTime });
    await expect(rest.getServerTime()).rejects.toThrow(/time falló/);
    expect(checkServerTime).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(mocks.ban).not.toHaveBeenCalled();
  });

  it('un 5xx no se trata como baneo', async () => {
    const checkServerTime = vi.fn<BinanceReadClient['checkServerTime']>().mockRejectedValue(new ServerError('x', 502));
    const { rest, mocks } = setup({ checkServerTime });
    await expect(rest.getServerTime()).rejects.toThrow();
    expect(mocks.ban).not.toHaveBeenCalled();
  });

  it('un error que no es del SDK (TypeError) no se reintenta y se propaga con el endpoint', async () => {
    const checkServerTime = vi.fn<BinanceReadClient['checkServerTime']>().mockRejectedValue(new TypeError('boom'));
    const { rest } = setup({ checkServerTime });
    await expect(rest.getServerTime()).rejects.toThrow(/time falló: boom/);
    expect(checkServerTime).toHaveBeenCalledTimes(1);
  });

  it('el error final nombra el endpoint y conserva la causa original', async () => {
    const original = new ServerError('Service Unavailable', 503);
    const { rest } = setup({ klineCandlestickData: vi.fn().mockRejectedValue(original) });
    const failure = await rest.getKlines('SOLUSDT', '1h', { limit: 10 }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('klines SOLUSDT 1h');
    expect((failure as Error).cause).toBe(original);
  });

  it('los intentos de red se detienen exactamente en restMaxRetries (1 + N llamadas)', async () => {
    const checkServerTime = vi.fn<BinanceReadClient['checkServerTime']>().mockRejectedValue(new NetworkError('x'));
    const { rest, sleep } = setup({ checkServerTime }, undefined, { config: { restMaxRetries: 4 } });
    await expect(rest.getServerTime()).rejects.toThrow();
    expect(checkServerTime).toHaveBeenCalledTimes(5);
    expect(sleep).toHaveBeenCalledTimes(4);
  });

  it('con restMaxRetries en 0 no reintenta ni espera', async () => {
    const checkServerTime = vi.fn<BinanceReadClient['checkServerTime']>().mockRejectedValue(new ServerError('x', 500));
    const { rest, sleep } = setup({ checkServerTime }, undefined, { config: { restMaxRetries: 0 } });
    await expect(rest.getServerTime()).rejects.toThrow();
    expect(checkServerTime).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('la espera del backoff no pasa de reconnectMaxMs', async () => {
    const checkServerTime = vi.fn<BinanceReadClient['checkServerTime']>().mockRejectedValue(new ServerError('x', 500));
    const config = { restMaxRetries: 4, reconnectBaseMs: 1000, reconnectMaxMs: 3000 };
    const { rest, sleep } = setup({ checkServerTime }, undefined, { config });
    await expect(rest.getServerTime()).rejects.toThrow();
    expect(sleep.mock.calls).toEqual([[1000], [2000], [3000], [3000]]);
  });

  it('la variación aleatoria baja la espera a la mitad como mínimo', async () => {
    const checkServerTime = vi
      .fn<BinanceReadClient['checkServerTime']>()
      .mockRejectedValueOnce(new ServerError('x', 500))
      .mockResolvedValue(res({ serverTime: 1 }));
    const { rest, sleep } = setup({ checkServerTime }, undefined, { random: () => 0 });
    await rest.getServerTime();
    expect(sleep.mock.calls).toEqual([[500]]);
  });

  it('cada reintento vuelve a pasar por la puerta de peso', async () => {
    const checkServerTime = vi
      .fn<BinanceReadClient['checkServerTime']>()
      .mockRejectedValueOnce(new ServerError('x', 500))
      .mockResolvedValue(res({ serverTime: 1 }));
    const { rest, mocks } = setup({ checkServerTime });
    await rest.getServerTime();
    expect(mocks.acquire).toHaveBeenCalledTimes(2);
  });

  it('una respuesta mal formada no se reintenta', async () => {
    const checkServerTime = vi.fn(() => Promise.resolve(res({ serverTime: 'hoy' })));
    const { rest, sleep } = setup({ checkServerTime });
    await expect(rest.getServerTime()).rejects.toThrow();
    expect(checkServerTime).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('registra rest_retry con el endpoint y el número de intento', async () => {
    const checkServerTime = vi
      .fn<BinanceReadClient['checkServerTime']>()
      .mockRejectedValueOnce(new NetworkError('x'))
      .mockResolvedValue(res({ serverTime: 1 }));
    const { rest } = setup({ checkServerTime });
    await rest.getServerTime();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'time', attempt: 1 }), 'rest_retry');
  });
});

describe('regla 1: solo lectura y sin API key', () => {
  it('las cuatro operaciones usan solo los cuatro métodos de lectura del cliente', async () => {
    const allowed = {
      checkServerTime: () => Promise.resolve(res({ serverTime: 1 })),
      exchangeInformation: () => Promise.resolve(res(exchangeInfo(symbolRaw('SOLUSDT')))),
      klineCandlestickData: () => Promise.resolve(res([])),
      markPrice: () =>
        Promise.resolve(res([{ symbol: 'SOLUSDT', markPrice: '1', lastFundingRate: '0', nextFundingTime: 1, time: 1 }])),
    };
    const touched = new Set<string>();
    const strict = new Proxy(allowed, {
      get(target, prop) {
        if (typeof prop === 'string') touched.add(prop);
        if (!(prop in target)) throw new Error(`método del SDK fuera de la lista de lectura: ${String(prop)}`);
        return Reflect.get(target, prop) as unknown;
      },
    });
    const { rest } = setup(strict);
    await rest.getServerTime();
    await rest.getExchangeInfo(['SOLUSDT']);
    await rest.getKlines('SOLUSDT', '1h', { limit: 1 });
    await rest.getFunding(['SOLUSDT']);
    expect([...touched].sort()).toEqual(['checkServerTime', 'exchangeInformation', 'klineCandlestickData', 'markPrice']);
  });

  it('el código de src/exchange/ no lee variables de entorno, no usa API key ni nombra endpoints TRADE', () => {
    const dir = new URL('./', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    expect(files).toContain('rest.ts');
    const forbidden =
      /process\.env|BINANCE_API|apiSecret|secretKey|apiKey:\s*['"`][^'"`]+['"`]|newOrder|newAlgoOrder|cancel(All)?(Open)?Orders?|cancelMultipleOrders|modifyOrder|testOrder|changeInitialLeverage|changeMarginType|changePositionMode|modifyIsolatedPositionMargin|placeMultipleOrders/;
    for (const file of files) {
      const source = readFileSync(new URL(file, dir), 'utf8');
      expect(source.match(forbidden), `${file} nombra algo prohibido`).toBeNull();
    }
  });
});
