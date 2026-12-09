// Prueba cómo el cliente REST espera tras un 429 o 418 usando el control de peso real (con reloj y sleep falsos): sin red ni esperas reales.
import {
  BadRequestError,
  NetworkError,
  RateLimitBanError,
  ServerError,
  TooManyRequestsError,
} from '@binance/derivatives-trading-usds-futures';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultMarketConfig } from '../config/market.js';
import { createBinanceRest, type BinanceReadClient } from './rest.js';
import { createWeightGate } from './weight-gate.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const ok = { data: () => Promise.resolve({ serverTime: 42 }), status: 200, headers: {}, rateLimits: [] };

beforeEach(() => {
  vi.clearAllMocks();
});

function setup(checkServerTime: () => Promise<unknown>, restMaxRetries = 2) {
  let now = 1_000_000;
  const events: string[] = [];
  const gate = createWeightGate({
    now: () => now,
    logger,
    weightLimit1m: 2400,
    weightSoftRatio: 0.6,
    rateLimitFallbackMs: 60_000,
    sleep: (ms) => {
      events.push(`gate-wait ${ms}`);
      now += ms;
      return Promise.resolve();
    },
  });
  const backoffSleep = vi.fn((ms: number) => {
    events.push(`backoff ${ms}`);
    return Promise.resolve();
  });
  const wrapped = vi.fn(() => {
    events.push('call');
    return checkServerTime();
  });
  const rest = createBinanceRest({
    client: { checkServerTime: wrapped } as unknown as BinanceReadClient,
    clock: { now: () => now, sync: () => Promise.resolve(0), offsetMs: 0, measured: true },
    gate,
    logger,
    config: { ...defaultMarketConfig, restMaxRetries },
    sleep: backoffSleep,
    random: () => 1,
  });
  return { rest, events, wrapped };
}

describe('REST: espera del 429 y el 418', () => {
  it.each([
    [429, new TooManyRequestsError('x')],
    [418, new RateLimitBanError('x')],
  ])('un %i hace esperar el plazo del baneo (60 s) antes del reintento', async (status, error) => {
    const { rest, events } = setup(vi.fn().mockRejectedValueOnce(error).mockResolvedValue(ok));
    expect(await rest.getServerTime()).toBe(42);
    expect(events).toEqual(['call', 'gate-wait 60000', 'call']);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ status, waitMs: 60_000 }), 'rate_limited');
  });

  it('un 429 no usa además el backoff de los transitorios', async () => {
    const { rest, events } = setup(vi.fn().mockRejectedValueOnce(new TooManyRequestsError('x')).mockResolvedValue(ok));
    await rest.getServerTime();
    expect(events.some((e) => e.startsWith('backoff'))).toBe(false);
  });

  it('un 429 repetido espera el plazo cada vez y no se rinde nunca (no cuenta en restMaxRetries)', async () => {
    const failing = vi.fn();
    for (let i = 0; i < 5; i++) failing.mockRejectedValueOnce(new TooManyRequestsError('x'));
    const { rest, wrapped } = setup(failing.mockResolvedValue(ok));
    expect(await rest.getServerTime()).toBe(42);
    expect(wrapped).toHaveBeenCalledTimes(6); // restMaxRetries = 2: seis intentos igual
  });

  it('un 418 con "banned until" espera hasta ese momento y devuelve los datos de la respuesta siguiente', async () => {
    const error = new RateLimitBanError('Way too many requests; IP banned until 1600000.');
    const { rest, events } = setup(vi.fn().mockRejectedValueOnce(error).mockResolvedValue(ok));
    expect(await rest.getServerTime()).toBe(42);
    expect(events).toEqual(['call', 'gate-wait 600000', 'call']);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ status: 418, waitMs: 600_000, until: 1_600_000 }),
      'rate_limited',
    );
  });

  it('un "banned until" ya pasado (reloj del bot adelantado) espera el plazo de reserva, nunca 0', async () => {
    const error = new RateLimitBanError('Way too many requests; IP banned until 100000.');
    const { rest, events } = setup(vi.fn().mockRejectedValueOnce(error).mockResolvedValue(ok));
    expect(await rest.getServerTime()).toBe(42);
    expect(events).toEqual(['call', 'gate-wait 60000', 'call']);
  });

  it('un 418 repetido con plazo pasado no produce reintentos sin espera', async () => {
    const error = new RateLimitBanError('banned until 100000.');
    const failing = vi.fn();
    for (let i = 0; i < 4; i++) failing.mockRejectedValueOnce(error);
    const { rest, events } = setup(failing.mockResolvedValue(ok));
    await rest.getServerTime();
    expect(events.filter((e) => e.startsWith('gate-wait'))).toHaveLength(4);
  });

  it('un 429 no gasta los reintentos de las fallas transitorias', async () => {
    const { rest, wrapped } = setup(
      vi
        .fn()
        .mockRejectedValueOnce(new TooManyRequestsError('x'))
        .mockRejectedValueOnce(new ServerError('x'))
        .mockRejectedValueOnce(new TooManyRequestsError('x'))
        .mockRejectedValueOnce(new NetworkError('x'))
        .mockResolvedValue(ok),
    );
    expect(await rest.getServerTime()).toBe(42);
    expect(wrapped).toHaveBeenCalledTimes(5);
  });

  it('con restMaxRetries 0 un 429 igual se reintenta (solo la red y los 5xx tienen tope)', async () => {
    const { rest, wrapped } = setup(vi.fn().mockRejectedValueOnce(new TooManyRequestsError('x')).mockResolvedValue(ok), 0);
    expect(await rest.getServerTime()).toBe(42);
    expect(wrapped).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ status: 429 }), 'rate_limited');
  });

  it('un 400 después de un 429 no se reintenta', async () => {
    const { rest, wrapped } = setup(
      vi.fn().mockRejectedValueOnce(new TooManyRequestsError('x')).mockRejectedValue(new BadRequestError('x')),
    );
    await expect(rest.getServerTime()).rejects.toThrow();
    expect(wrapped).toHaveBeenCalledTimes(2);
  });
});
