// Prueba que el reloj corregido y los pedidos REST que lo usan (klines, fundingRate) nunca mandan tiempos con decimales, con offset .5, y que los errores nuevos no filtran claves ni pasan de 300 caracteres de cuerpo.
import { describe, expect, it, vi } from 'vitest';
import { defaultMarketConfig } from '../config/market.js';
import { createServerClock } from './clock.js';
import { createBinanceRest, type BinanceReadClient } from './rest.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const res = (data: unknown) => ({ data: () => Promise.resolve(data as never), status: 200, headers: {}, rateLimits: [] });

async function clockWithHalfOffset(local: { v: number }, serverTime: number, t0: number, t1: number) {
  const seq = [t0, t1];
  const clock = createServerClock(() => Promise.resolve(serverTime), {
    systemNow: () => seq.shift() ?? local.v,
    skewWarnMs: 1e9,
    logger,
  });
  await clock.sync();
  return clock;
}

function restWith(client: Partial<BinanceReadClient>, clock: ReturnType<typeof createServerClock>) {
  return createBinanceRest({
    client: client as BinanceReadClient,
    clock,
    gate: { acquire: () => Promise.resolve(), update: vi.fn(), ban: vi.fn(), setLimit: vi.fn() },
    logger,
    config: { ...defaultMarketConfig, restMaxRetries: 0 },
    sleep: () => Promise.resolve(),
    random: () => 1,
  });
}

describe('reloj con offset terminado en .5', () => {
  it('now() devuelve un entero hacia abajo, con offset positivo y negativo', async () => {
    const local = { v: 10_000 };
    const pos = await clockWithHalfOffset(local, 2_000, 1_000, 1_001); // offset = 2000 - 1000.5 = 999.5
    expect(pos.offsetMs).toBe(999.5);
    expect(pos.now()).toBe(10_999);
    const neg = await clockWithHalfOffset(local, 500, 1_000, 1_001); // offset = -500.5
    expect(neg.offsetMs).toBe(-500.5);
    expect(neg.now()).toBe(9_499);
  });

  it('klines no manda tiempos decimales y el filtro de velas cerradas no cambia por el floor', async () => {
    const H = 3_600_000;
    // offset = 10 h + 0,5 ms; el reloj local queda en 1000, así que now() = 10 h + 1000
    const clock = await clockWithHalfOffset({ v: 1_000 }, 10 * H + 1_001, 1_000, 1_001);
    expect(clock.now()).toBe(10 * H + 1_000);
    const row = (open: number) => [open, '1', '2', '0.5', '1.5', '10', open + H - 1, '15', 3];
    const sent: unknown[] = [];
    const rest = restWith(
      {
        klineCandlestickData: (p) => {
          sent.push(p);
          return Promise.resolve(res([row(8 * H), row(9 * H), row(10 * H)]));
        },
      },
      clock,
    );
    const candles = await rest.getKlines('SOLUSDT', '1h', { limit: 3 });
    expect(candles.map((c) => c.openTime)).toEqual([8 * H, 9 * H]);
    expect(sent).toHaveLength(1);
  });

  it('fundingRate recibe endTime entero con offset .5', async () => {
    const clock = await clockWithHalfOffset({ v: 50_000 }, 2_000, 1_000, 1_001);
    const seen: unknown[] = [];
    const rest = restWith(
      {
        getFundingRateHistory: (p) => {
          seen.push(p?.startTime, p?.endTime);
          return Promise.resolve(res([]));
        },
      },
      clock,
    );
    await rest.getFundingRateHistory('SOLUSDT', { startTime: 1, endTime: clock.now(), limit: 10 });
    expect(seen).toHaveLength(2);
    expect(seen.every((n) => Number.isInteger(n))).toBe(true);
  });
});

describe('errores de parseo no filtran datos sensibles', () => {
  const clock = { now: () => 1_765_242_000_000, sync: () => Promise.resolve(0), offsetMs: 0, measured: true };

  it('recorta el cuerpo a 300 caracteres y no incluye claves ni firmas', async () => {
    const body = { code: -1, msg: 'x'.repeat(5_000) };
    const rest = restWith({ klineCandlestickData: () => Promise.resolve(res(body)) }, clock);
    const error = await rest.getKlines('SOLUSDT', '1h', { limit: 10 }).catch((e: Error) => e);
    const message = (error as Error).message;
    const excerpt = message.split('Cuerpo: ')[1]?.split('. Parámetros')[0] ?? '';
    expect(excerpt.length).toBeLessThanOrEqual(300);
    expect(message).toContain('klines SOLUSDT 1h');
    expect(message).not.toMatch(/apiKey|signature|secret|X-MBX-APIKEY/i);
  });

  it('los parámetros del error son solo los de mercado (symbol, interval, startTime, limit)', async () => {
    const rest = restWith({ klineCandlestickData: () => Promise.resolve(res({ code: -1 })) }, clock);
    const error = (await rest.getKlines('SOLUSDT', '4h', { startTime: 5, limit: 7 }).catch((e: Error) => e)) as Error;
    expect(error.message).toContain('{"symbol":"SOLUSDT","interval":"4h","startTime":5,"limit":7}');
  });

  it('un cuerpo no serializable (undefined) da un error claro, sin romperse', async () => {
    const rest = restWith({ getFundingRateHistory: () => Promise.resolve(res(undefined)) }, clock);
    await expect(rest.getFundingRateHistory('SOLUSDT', { startTime: 1, endTime: 2, limit: 1 })).rejects.toThrow(/fundingRate SOLUSDT: respuesta inesperada/);
  });
});
