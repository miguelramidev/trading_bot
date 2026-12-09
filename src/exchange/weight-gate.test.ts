// Prueba el control de peso: umbral del 60 %, espera hasta el próximo minuto y prohibiciones 429/418.
import { describe, expect, it, vi } from 'vitest';
import { createWeightGate } from './weight-gate.js';

function setup(startMs = 0, over: { weightLimit1m?: number; weightSoftRatio?: number } = {}) {
  let now = startMs;
  const waits: number[] = [];
  const warn = vi.fn();
  const error = vi.fn();
  const gate = createWeightGate({
    now: () => now,
    logger: { info: vi.fn(), warn, error },
    weightLimit1m: over.weightLimit1m ?? 100,
    weightSoftRatio: over.weightSoftRatio ?? 0.6,
    rateLimitFallbackMs: 60_000,
    sleep: (ms) => {
      waits.push(ms);
      now += ms;
      return Promise.resolve();
    },
  });
  return { gate, waits, warn, error, setNow: (t: number) => (now = t), getNow: () => now };
}

describe('createWeightGate', () => {
  it('deja pasar mientras no se pase del 60 %', async () => {
    const { gate, waits } = setup();
    await gate.acquire(30);
    await gate.acquire(30);
    expect(waits).toEqual([]);
  });

  it('espera hasta el próximo minuto si se pasaría del umbral', async () => {
    const { gate, waits, warn } = setup(10_000);
    await gate.acquire(30);
    await gate.acquire(30);
    await gate.acquire(5);
    expect(waits).toEqual([50_000]);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ waitMs: 50_000 }), 'rate_limit_throttle');
  });

  it('update corrige el peso usado con el valor de Binance', async () => {
    const { gate, waits } = setup();
    gate.update(59);
    await gate.acquire(5);
    expect(waits).toEqual([60_000]);
  });

  it('un pedido más caro que el umbral sale igual en un minuto vacío', async () => {
    const { gate, waits } = setup();
    await gate.acquire(80);
    expect(waits).toEqual([]);
  });

  it('ban sin Retry-After usa el valor de respaldo y no deja salir pedidos antes', async () => {
    const { gate, waits, error } = setup();
    gate.ban(429);
    await gate.acquire(1);
    expect(waits).toEqual([60_000]);
    expect(error).toHaveBeenCalledWith({ status: 429, waitMs: 60_000, until: 60_000 }, 'rate_limited');
  });

  it('ban con Retry-After espera ese plazo', async () => {
    const { gate, waits } = setup();
    gate.ban(418, 120_000);
    await gate.acquire(1);
    expect(waits[0]).toBe(120_000);
  });
});

describe('createWeightGate: bordes', () => {
  it('el umbral exacto pasa y un peso más lo hace esperar', async () => {
    const { gate, waits } = setup(10_000);
    await gate.acquire(59);
    await gate.acquire(1); // 60 = 0.6 * 100: pasa
    expect(waits).toEqual([]);
    await gate.acquire(1); // 61: espera
    expect(waits).toEqual([50_000]);
  });

  it('con los valores reales (2400 y 0.6) el umbral es 1440 exactos', async () => {
    const { gate, waits } = setup(0, { weightLimit1m: 2400, weightSoftRatio: 0.6 });
    await gate.acquire(1430);
    await gate.acquire(10);
    expect(waits).toEqual([]);
    await gate.acquire(1);
    expect(waits).toEqual([60_000]);
  });

  it('un pedido con costo 0 pasa aunque el minuto esté lleno', async () => {
    const { gate, waits } = setup();
    await gate.acquire(60);
    await gate.acquire(0);
    expect(waits).toEqual([]);
  });

  it('al cambiar el minuto el peso usado vuelve a cero', async () => {
    const { gate, waits, setNow } = setup(10_000);
    await gate.acquire(60);
    setNow(60_000);
    await gate.acquire(60);
    expect(waits).toEqual([]);
  });

  it('un milisegundo antes del cambio de minuto sigue contando; justo en el cambio ya no', async () => {
    const before = setup(59_999);
    await before.gate.acquire(60);
    await before.gate.acquire(1);
    expect(before.waits).toEqual([1]);

    const at = setup(59_999);
    await at.gate.acquire(60);
    at.setNow(60_000);
    await at.gate.acquire(1);
    expect(at.waits).toEqual([]);
  });

  it('update en un minuto nuevo no arrastra el peso del minuto anterior', async () => {
    const { gate, waits, setNow } = setup();
    gate.update(59);
    setNow(60_000);
    await gate.acquire(60);
    expect(waits).toEqual([]);
  });

  it('update(0) libera el minuto', async () => {
    const { gate, waits } = setup();
    await gate.acquire(60);
    gate.update(0);
    await gate.acquire(60);
    expect(waits).toEqual([]);
  });

  it('con el minuto lleno según Binance, espera hasta el próximo minuto desde la hora actual', async () => {
    const { gate, waits } = setup(25_000);
    gate.update(100);
    await gate.acquire(1);
    expect(waits).toEqual([35_000]);
  });

  it('un pedido más caro que el umbral espera si ya hay peso usado y sale en el minuto vacío', async () => {
    const { gate, waits, getNow } = setup();
    await gate.acquire(10);
    await gate.acquire(80);
    expect(waits).toEqual([60_000]);
    expect(getNow()).toBe(60_000);
  });

  it('el aviso rate_limit_throttle lleva usado, costo, umbral y espera', async () => {
    const { gate, warn } = setup(10_000);
    await gate.acquire(50);
    await gate.acquire(20);
    expect(warn).toHaveBeenCalledWith({ used: 50, cost: 20, threshold: 60, waitMs: 50_000 }, 'rate_limit_throttle');
  });

  it('setLimit baja el umbral desde ese momento', async () => {
    const { gate, waits } = setup(10_000);
    gate.setLimit(50); // umbral 30
    await gate.acquire(20);
    await gate.acquire(10); // 30: pasa
    expect(waits).toEqual([]);
    await gate.acquire(1);
    expect(waits).toEqual([50_000]);
  });

  it('setLimit sube el umbral', async () => {
    const { gate, waits } = setup();
    gate.setLimit(1000); // umbral 600
    await gate.acquire(500);
    await gate.acquire(100);
    expect(waits).toEqual([]);
  });

  it('un ban con plazo deja salir los pedidos recién cuando vence', async () => {
    const { gate, waits, getNow } = setup(5_000);
    gate.ban(429, 7_000);
    await gate.acquire(1);
    expect(waits).toEqual([7_000]);
    expect(getNow()).toBe(12_000);
  });

  it('pasado el plazo del ban, los pedidos salen sin esperar', async () => {
    const { gate, waits, setNow } = setup(5_000);
    gate.ban(418, 7_000);
    setNow(12_000);
    await gate.acquire(1);
    expect(waits).toEqual([]);
  });

  it('el ban registra el status y la espera como error rate_limited', () => {
    const { gate, error } = setup();
    gate.ban(418, 90_000);
    expect(error).toHaveBeenCalledWith({ status: 418, waitMs: 90_000, until: 90_000 }, 'rate_limited');
  });

  it('un segundo ban con un plazo más corto no acorta uno que sigue vigente', async () => {
    const { gate, waits } = setup();
    gate.ban(418, 120_000);
    gate.ban(429, 1_000);
    await gate.acquire(1);
    expect(waits.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(120_000);
  });

  it('después de un ban largo el peso del minuto anterior ya no cuenta', async () => {
    const { gate, waits } = setup(0);
    await gate.acquire(60);
    gate.ban(429, 120_000);
    await gate.acquire(60);
    expect(waits).toEqual([120_000]);
  });

  it('varios acquire concurrentes nunca pasan del umbral dentro de un mismo minuto', async () => {
    // Timers y hora falsos que avanzan juntos: así los acquire se reanudan en el momento real de la espera.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const gate = createWeightGate({
        now: () => Date.now(),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        weightLimit1m: 100,
        weightSoftRatio: 0.6,
        rateLimitFallbackMs: 60_000,
      });
      const released: { minute: number; cost: number }[] = [];
      const request = (cost: number) =>
        gate.acquire(cost).then(() => {
          released.push({ minute: Math.floor(Date.now() / 60_000), cost });
        });
      const all = Promise.all([25, 25, 25, 25, 25, 25, 25].map(request));
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await all;
      expect(released).toHaveLength(7);
      const perMinute = new Map<number, number>();
      for (const { minute, cost } of released) perMinute.set(minute, (perMinute.get(minute) ?? 0) + cost);
      expect(Math.max(...perMinute.values())).toBeLessThanOrEqual(60);
      expect([...perMinute.keys()]).toEqual([0, 1, 2, 3]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('los acquire que esperan un ban salen todos cuando vence, sin perderse ninguno', async () => {
    const { gate, getNow } = setup(0);
    gate.ban(429, 30_000);
    const times: number[] = [];
    await Promise.all([1, 1, 1].map((cost) => gate.acquire(cost).then(() => times.push(getNow()))));
    expect(times).toHaveLength(3);
    expect(Math.min(...times)).toBeGreaterThanOrEqual(30_000);
  });
});
