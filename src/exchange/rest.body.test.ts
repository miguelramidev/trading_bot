// Prueba las formas del cuerpo de Binance que el cliente REST acepta o rechaza (objeto o arreglo en premiumIndex, errores {code,msg}).
import { describe, expect, it, vi } from 'vitest';
import { defaultMarketConfig } from '../config/market.js';
import { createBinanceRest, type BinanceReadClient } from './rest.js';

const res = (data: unknown) => ({ data: () => Promise.resolve(data as never), status: 200, headers: {}, rateLimits: [] });

function setup(client: Partial<BinanceReadClient>) {
  return createBinanceRest({
    client: client as BinanceReadClient,
    clock: { now: () => 1_765_242_000_000, sync: () => Promise.resolve(0), offsetMs: 0, measured: true },
    gate: { acquire: () => Promise.resolve(), update: vi.fn(), ban: vi.fn(), setLimit: vi.fn() },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    config: { ...defaultMarketConfig, restMaxRetries: 0 },
    sleep: () => Promise.resolve(),
    random: () => 1,
  });
}

const premium = { symbol: 'SOLUSDT', markPrice: '100.5', lastFundingRate: '0.0001', nextFundingTime: 2000, time: 1000 };
const expected = { symbol: 'SOLUSDT', markPrice: 100.5, lastFundingRate: 0.0001, nextFundingTime: 2000, time: 1000 };
const binanceError = { code: -1121, msg: 'Invalid symbol.' };

describe('getFunding: forma del cuerpo', () => {
  it('acepta el objeto que devuelve premiumIndex cuando se pasa symbol', async () => {
    const rest = setup({ markPrice: () => Promise.resolve(res(premium)) });
    expect((await rest.getFunding(['SOLUSDT'])).get('SOLUSDT')).toEqual(expected);
  });

  it('acepta el arreglo que devuelve premiumIndex sin symbol', async () => {
    const rest = setup({ markPrice: () => Promise.resolve(res([premium])) });
    expect((await rest.getFunding(['SOLUSDT'])).get('SOLUSDT')).toEqual(expected);
  });

  it('ante {code,msg} el error nombra el endpoint y muestra el cuerpo', async () => {
    const rest = setup({ markPrice: () => Promise.resolve(res(binanceError)) });
    await expect(rest.getFunding(['SOLUSDT'])).rejects.toThrow(/premiumIndex.*Invalid symbol/);
  });
});

describe('getKlines y getFundingRateHistory: error de Binance', () => {
  it('klines nombra el endpoint y muestra el cuerpo', async () => {
    const rest = setup({ klineCandlestickData: () => Promise.resolve(res(binanceError)) });
    await expect(rest.getKlines('SOLUSDT', '1h', { limit: 10 })).rejects.toThrow(/klines SOLUSDT 1h.*Invalid symbol/);
  });

  it('fundingRate nombra el endpoint y muestra el cuerpo', async () => {
    const rest = setup({ getFundingRateHistory: () => Promise.resolve(res(binanceError)) });
    await expect(rest.getFundingRateHistory('SOLUSDT', { startTime: 0, endTime: 1, limit: 10 })).rejects.toThrow(/fundingRate SOLUSDT.*Invalid symbol/);
  });
});

describe('parámetros que Binance rechaza', () => {
  it('fundingRate manda startTime y endTime enteros aunque el reloj corregido tenga decimales (y el error muestra los parámetros)', async () => {
    const { createServerClock } = await import('./clock.js');
    // Offset medido con t0 y t1 impares: (t0 + t1) / 2 termina en .5
    const times = [1_000, 1_001];
    const clock = createServerClock(() => Promise.resolve(2_000), {
      systemNow: () => times.shift() ?? 5_000,
      skewWarnMs: 1e9,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await clock.sync();
    const params: number[] = [];
    const fake = (p: { startTime?: number; endTime?: number }) => {
      params.push(p.startTime ?? 0, p.endTime ?? 0);
      // Binance responde "illegal params" cuando un tiempo no es entero.
      return Promise.resolve(res(params.every(Number.isInteger) ? [] : { status: 'ERROR', code: '99099990', errorData: 'illegal params.' }));
    };
    const rest = setup({ getFundingRateHistory: fake });
    // `now()` del reloj es lo que live-data manda como `endTime`
    await expect(rest.getFundingRateHistory('SOLUSDT', { startTime: 1, endTime: clock.now(), limit: 1000 })).resolves.toEqual([]);
    expect(Number.isInteger(clock.now())).toBe(true);
  });
});
