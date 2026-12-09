// Prueba el reloj del servidor: diferencia con un reloj local atrasado y aviso de desfase.
import { describe, expect, it, vi } from 'vitest';
import { createServerClock, sleep } from './clock.js';

const MIN = 60_000;

describe('createServerClock', () => {
  it('corrige un reloj local 11 minutos atrasado y avisa', async () => {
    const warn = vi.fn();
    const server = 1_700_000_000_000;
    let local = server - 11 * MIN;
    const clock = createServerClock(
      () => {
        local += 100; // el pedido tarda 100 ms
        return Promise.resolve(server + 50);
      },
      { logger: { info: vi.fn(), warn, error: vi.fn() }, skewWarnMs: 1_000, systemNow: () => local },
    );
    expect(clock.now()).toBe(local);
    await clock.sync();
    expect(clock.offsetMs).toBe(11 * MIN);
    expect(clock.now()).toBe(local + 11 * MIN);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ offsetMs: 11 * MIN }), 'clock_skew');
  });

  it('no avisa si la diferencia es chica', async () => {
    const warn = vi.fn();
    const clock = createServerClock(() => Promise.resolve(1_000_200), {
      logger: { info: vi.fn(), warn, error: vi.fn() },
      skewWarnMs: 1_000,
      systemNow: () => 1_000_000,
    });
    await clock.sync();
    expect(clock.offsetMs).toBe(200);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('createServerClock: bordes', () => {
  const quiet = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

  /** Reloj local que devuelve estos valores, uno por cada lectura. */
  function sequence(...values: number[]) {
    let i = 0;
    return () => {
      const value = values[Math.min(i, values.length - 1)];
      i++;
      if (value === undefined) throw new Error('sin valores');
      return value;
    };
  }

  it('antes de la primera sync, now() es el reloj local y la diferencia es 0', () => {
    const clock = createServerClock(() => Promise.resolve(0), { logger: quiet(), skewWarnMs: 1_000, systemNow: () => 5_000 });
    expect(clock.now()).toBe(5_000);
    expect(clock.offsetMs).toBe(0);
  });

  it('un reloj local adelantado da una diferencia negativa, corrige hacia atrás y avisa', async () => {
    const logger = quiet();
    const clock = createServerClock(() => Promise.resolve(1_995_000), {
      logger,
      skewWarnMs: 1_000,
      systemNow: () => 2_000_000,
    });
    await clock.sync();
    expect(clock.offsetMs).toBe(-5_000);
    expect(clock.now()).toBe(1_995_000);
    expect(logger.warn).toHaveBeenCalledWith({ offsetMs: -5_000, skewWarnMs: 1_000 }, 'clock_skew');
  });

  it('un reloj local adelantado 11 minutos se corrige y avisa', async () => {
    const logger = quiet();
    const server = 1_700_000_000_000;
    const clock = createServerClock(() => Promise.resolve(server), { logger, skewWarnMs: 1_000, systemNow: () => server + 11 * 60_000 });
    await clock.sync();
    expect(clock.offsetMs).toBe(-11 * 60_000);
    expect(clock.now()).toBe(server + 11 * 60_000 - 11 * 60_000);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    [1_000, false],
    [-1_000, false],
    [1_001, true],
    [-1_001, true],
  ])('con diferencia %i ms avisa: %s (solo si pasa el umbral de 1000)', async (diff, warns) => {
    const logger = quiet();
    const clock = createServerClock(() => Promise.resolve(10_000 + diff), { logger, skewWarnMs: 1_000, systemNow: () => 10_000 });
    await clock.sync();
    expect(clock.offsetMs).toBe(diff);
    expect(logger.warn).toHaveBeenCalledTimes(warns ? 1 : 0);
  });

  it('sync no falla por una diferencia grande: devuelve la diferencia', async () => {
    const clock = createServerClock(() => Promise.resolve(10_000 + 3_600_000), { logger: quiet(), skewWarnMs: 1_000, systemNow: () => 10_000 });
    await expect(clock.sync()).resolves.toBe(3_600_000);
  });

  it('usa el punto medio del pedido: servidor - (t0 + t1) / 2', async () => {
    // t0 = 1000, t1 = 1200: punto medio 1100; el servidor dijo 1600: diferencia 500.
    const clock = createServerClock(() => Promise.resolve(1_600), { logger: quiet(), skewWarnMs: 10_000, systemNow: sequence(1_000, 1_200) });
    await expect(clock.sync()).resolves.toBe(500);
    expect(clock.offsetMs).toBe(500);
  });

  it('una segunda sync reemplaza la diferencia anterior', async () => {
    const times = [1_300, 1_100];
    const clock = createServerClock(() => Promise.resolve(times.shift() ?? 0), { logger: quiet(), skewWarnMs: 10_000, systemNow: () => 1_000 });
    await clock.sync();
    expect(clock.offsetMs).toBe(300);
    await clock.sync();
    expect(clock.offsetMs).toBe(100);
  });

  it('si el pedido de hora falla siempre, sync no falla: conserva la diferencia anterior y avisa clock_sync_failed', async () => {
    const fetch = vi.fn<() => Promise<number>>().mockResolvedValueOnce(1_300).mockRejectedValue(new Error('sin red'));
    const logger = quiet();
    const clock = createServerClock(fetch, { logger, skewWarnMs: 10_000, systemNow: () => 1_000, maxAttempts: 2 });
    await clock.sync();
    await expect(clock.sync()).resolves.toBe(300);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: 'sin red', attempts: 2 }), 'clock_sync_failed');
    expect(clock.offsetMs).toBe(300);
    expect(clock.now()).toBe(1_300);
  });

  it('now() sigue el reloj local: avanza lo mismo que avanza el local', async () => {
    let local = 1_000;
    const clock = createServerClock(() => Promise.resolve(1_500), { logger: quiet(), skewWarnMs: 10_000, systemNow: () => local });
    await clock.sync();
    local += 250;
    expect(clock.now()).toBe(1_750);
  });
});

describe('sleep', () => {
  it('se resuelve recién cuando pasa el tiempo pedido', async () => {
    vi.useFakeTimers();
    try {
      let done = false;
      const pending = sleep(100).then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(99);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('createServerClock: errores del pedido (ban, red)', () => {
  const quiet = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

  it('un error cuenta como intento fallido, espera el backoff y la medición siguiente se acepta', async () => {
    const fetch = vi.fn<() => Promise<number>>().mockRejectedValueOnce(new Error('socket hang up')).mockResolvedValue(1_300);
    const sleep = vi.fn(() => Promise.resolve());
    const clock = createServerClock(fetch, {
      logger: quiet(),
      skewWarnMs: 10_000,
      systemNow: () => 1_000,
      maxAttempts: 3,
      retryDelayMs: (attempt) => 100 * (attempt + 1),
      sleep,
    });
    await expect(clock.sync()).resolves.toBe(300);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(100);
  });

  it('beforeMeasure corre antes de tomar t0: la espera del ban no entra en t1 - t0', async () => {
    let local = 0;
    const beforeMeasure = vi.fn(() => {
      local += 600_000; // espera de un ban
      return Promise.resolve();
    });
    const clock = createServerClock(
      () => {
        local += 100;
        return Promise.resolve(local - 50);
      },
      { logger: quiet(), skewWarnMs: 10_000, maxRttMs: 2_000, systemNow: () => local, beforeMeasure },
    );
    await clock.sync();
    expect(beforeMeasure).toHaveBeenCalledTimes(1);
    expect(clock.offsetMs).toBe(0); // servidor = punto medio del pedido; con la espera dentro habría descartado la medición
  });

  it('measured es false hasta la primera medición válida y no vuelve a false si una sync posterior falla', async () => {
    const fetch = vi.fn<() => Promise<number>>().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(1_300).mockRejectedValue(new Error('x'));
    const clock = createServerClock(fetch, { logger: quiet(), skewWarnMs: 10_000, systemNow: () => 1_000 });
    expect(clock.measured).toBe(false);
    await clock.sync();
    expect(clock.measured).toBe(false);
    await clock.sync();
    expect(clock.measured).toBe(true);
    await clock.sync();
    expect(clock.measured).toBe(true);
  });

  it('no espera después del último intento fallido', async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const clock = createServerClock(() => Promise.reject(new Error('x')), {
      logger: quiet(),
      skewWarnMs: 1_000,
      maxAttempts: 2,
      retryDelayMs: () => 5,
      sleep,
    });
    await clock.sync();
    expect(sleep).toHaveBeenCalledTimes(1);
  });
});

describe('createServerClock: pedidos lentos (rtt)', () => {
  const H = 3_600_000;

  it('descarta una medición cuyo pedido tardó más que maxRttMs y conserva la diferencia anterior', async () => {
    let system = 10 * H;
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const clock = createServerClock(
      () => {
        system += 40_000; // el pedido tarda 40 s
        return Promise.resolve(system);
      },
      { logger, skewWarnMs: 1_000, maxRttMs: 2_000, maxAttempts: 3, systemNow: () => system },
    );
    await clock.sync();
    expect(clock.offsetMs).toBe(0); // sin descarte habría quedado en 20 000
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ attempts: 3 }), 'clock_sync_rejected');
  });

  it('repite la medición y usa la primera que cumple el tope', async () => {
    let system = 0;
    const rtts = [10_000, 100];
    const clock = createServerClock(
      () => {
        system += rtts.shift() ?? 0;
        return Promise.resolve(system + 5_000);
      },
      { logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, skewWarnMs: 60_000, maxRttMs: 2_000, maxAttempts: 3, systemNow: () => system },
    );
    await clock.sync();
    expect(clock.offsetMs).toBe(5_050); // servidor 15 100, punto medio local 10 050
  });
});
