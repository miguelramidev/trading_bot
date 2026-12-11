// Prueba el orquestador de la sesión de práctica (`createPracticeSession`) con la API falsa, un temporizador y un reloj falsos y un doble de los gráficos:
// carga, un paso, reproducción (un pedido por vez, intervalo descontado), fin de datos, errores y 409 al avanzar, terminar, resumen y avisos.
import { describe, expect, it, vi } from 'vitest';
import type { SessionDelta, SessionView } from '../../../src/practice/contract';
import { createFakeApi, type FakeApi } from '../api/fake-api';
import { PracticeApiError, type PracticeApi } from '../api/practice-api';
import { createPracticeSession, type SessionCharts } from './practice-session';

const networkError = () => new PracticeApiError({ kind: 'network' });
const httpError = (status: number, code: string) => new PracticeApiError({ kind: 'http', status, code, sessionId: null });

/** Deja correr las promesas pendientes (sin esperas reales). */
async function flush(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

function createFakeTimer() {
  let next = 1;
  const pending = new Map<number, { fn: () => void; ms: number }>();
  return {
    set(fn: () => void, ms: number): number {
      const handle = next++;
      pending.set(handle, { fn, ms });
      return handle;
    },
    clear(handle: unknown): void {
      pending.delete(handle as number);
    },
    /** Los pendientes, en orden. */
    pending: () => [...pending.values()],
    /** Dispara el temporizador pendiente (el más viejo) y deja correr las promesas. */
    async fire(): Promise<void> {
      const first = pending.entries().next().value;
      if (first === undefined) throw new Error('no hay temporizador pendiente');
      pending.delete(first[0]);
      first[1].fn();
      await flush();
    },
  };
}

function createFakeClock() {
  let now = 0;
  return { now: () => now, tick: (ms: number) => void (now += ms) };
}

function createCharts() {
  const appended: SessionDelta['appended'][] = [];
  const resets: SessionView[] = [];
  const charts: SessionCharts = {
    reset: (view) => resets.push(view),
    append: (delta) => appended.push(delta),
  };
  return { charts, appended, resets };
}

/** Un pedido que queda colgado hasta que el test lo suelta. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function setup(options: Parameters<typeof createFakeApi>[0] = {}, wrap?: (raw: FakeApi) => PracticeApi) {
  const raw = createFakeApi(options);
  const api = wrap ? wrap(raw) : raw;
  const timer = createFakeTimer();
  const clock = createFakeClock();
  const { charts, appended, resets } = createCharts();
  const session = createPracticeSession({ api, charts, timer, clock });
  const view = await raw.createSession();
  return { raw, api, timer, clock, charts, appended, resets, session, view };
}

async function setupReady(options: Parameters<typeof createFakeApi>[0] = {}, wrap?: (raw: FakeApi) => PracticeApi) {
  const ctx = await setup(options, wrap);
  await ctx.session.load(ctx.view.id, ctx.view);
  return ctx;
}

describe('practice-session: cargar', () => {
  it('con initial no pide la sesión, resetea el gráfico una vez y queda ready', async () => {
    const getSession = vi.fn();
    const { session, resets, view } = await setup({}, (raw) => ({ ...raw, getSession }));
    expect(session.getState().status).toBe('loading');
    await session.load(view.id, view);
    expect(getSession).not.toHaveBeenCalled();
    expect(resets).toEqual([view]);
    expect(session.getState()).toMatchObject({ status: 'ready', step: 0, playing: false, inFlight: false, notice: null });
  });

  it('sin initial pide la sesión al servidor', async () => {
    const { session, view, resets } = await setup();
    await session.load(view.id);
    expect(session.getState().status).toBe('ready');
    expect(resets).toHaveLength(1);
  });

  it('una sesión inexistente da not_found', async () => {
    const { session, resets } = await setup();
    await session.load('no-existe');
    expect(session.getState().status).toBe('not_found');
    expect(resets).toHaveLength(0);
  });

  it('un error de red da error y retry recarga', async () => {
    const { session, raw, view, resets } = await setup();
    raw.failNext(networkError());
    await session.load(view.id);
    expect(session.getState().status).toBe('error');
    session.retry();
    await flush();
    expect(session.getState().status).toBe('ready');
    expect(resets).toHaveLength(1);
  });

  it('un 400 INVALID_REQUEST da not_found, sin gráfico y sin ofrecer reintento', async () => {
    const { session, raw, resets } = await setup();
    raw.failNext(httpError(400, 'INVALID_REQUEST'));
    await session.load('abc');
    expect(session.getState().status).toBe('not_found');
    expect(resets).toHaveLength(0);
    session.retry();
    await flush();
    expect(session.getState().status).toBe('not_found');
  });

  it.each([
    [500, 'INTERNAL'],
    [400, 'OTHER_CODE'],
    [503, 'UNAVAILABLE'],
  ])('un %i %s en la carga sigue dando error, y retry recarga', async (status, code) => {
    const { session, raw, view, resets } = await setup();
    raw.failNext(httpError(status, code));
    await session.load(view.id);
    expect(session.getState().status).toBe('error');
    session.retry();
    await flush();
    expect(session.getState().status).toBe('ready');
    expect(resets).toHaveLength(1);
  });

  it('una sesión terminada da finished', async () => {
    const { session, raw, view, resets } = await setup();
    await raw.finish(view.id);
    await session.load(view.id);
    expect(session.getState().status).toBe('finished');
    expect(resets).toHaveLength(0);
  });

  it('una sesión descartada da not_found', async () => {
    const { session, raw, view } = await setup();
    await raw.discard(view.id);
    await session.load(view.id);
    expect(session.getState().status).toBe('not_found');
  });

  it('un segundo load en vuelo descarta la respuesta vieja', async () => {
    const slow = deferred<SessionView>();
    const { session, view, resets } = await setup({}, (raw) => ({ ...raw, getSession: () => slow.promise }));
    const secondView: SessionView = { ...view, step: 5 };
    const first = session.load('vieja');
    await session.load('nueva', secondView);
    slow.resolve({ ...view, step: 99 });
    await first;
    await flush();
    expect(session.getState()).toMatchObject({ status: 'ready', step: 5 });
    expect(resets).toEqual([secondView]);
  });

  it('un error de la carga vieja no pisa la sesión nueva', async () => {
    const slow = deferred<SessionView>();
    const { session, view } = await setup({}, (raw) => ({ ...raw, getSession: () => slow.promise }));
    const first = session.load('vieja');
    await session.load(view.id, view);
    slow.reject(networkError());
    await first;
    await flush();
    expect(session.getState().status).toBe('ready');
  });
});

describe('practice-session: un paso', () => {
  it('suma 1, hace un solo append y anuncia stepped', async () => {
    const { session, appended } = await setupReady();
    session.stepOnce();
    await flush();
    const state = session.getState();
    expect(state.step).toBe(1);
    expect(state.inFlight).toBe(false);
    expect(appended).toHaveLength(1);
    expect(appended[0]?.['15m']).toHaveLength(1);
    expect(state.announcement).toMatchObject({ kind: 'stepped' });
  });

  it('dos pasos seguidos anuncian con seq distinto', async () => {
    const { session } = await setupReady();
    session.stepOnce();
    await flush();
    const first = session.getState().announcement;
    session.stepOnce();
    await flush();
    const second = session.getState().announcement;
    expect(second?.kind).toBe('stepped');
    expect(second?.seq).toBeGreaterThan(first?.seq ?? 0);
    expect(session.getState().step).toBe(2);
  });

  it('con un pedido en vuelo, stepOnce y togglePlay se ignoran', async () => {
    const gate = deferred<void>();
    const advance = vi.fn();
    const { session } = await setupReady({}, (raw) => ({
      ...raw,
      advance: async (id, body) => {
        advance();
        await gate.promise;
        return raw.advance(id, body);
      },
    }));
    session.stepOnce();
    await flush();
    expect(session.getState().inFlight).toBe(true);
    session.stepOnce();
    session.togglePlay();
    await flush();
    expect(advance).toHaveBeenCalledTimes(1);
    expect(session.getState().playing).toBe(false);
    gate.resolve();
    await flush();
    expect(session.getState()).toMatchObject({ step: 1, inFlight: false });
  });

  it('mientras reproduce, stepOnce se ignora', async () => {
    const { session, raw } = await setupReady();
    const spy = vi.spyOn(raw, 'advance');
    session.togglePlay();
    await flush();
    expect(spy).toHaveBeenCalledTimes(1);
    session.stepOnce();
    await flush();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(session.getState().step).toBe(1);
  });
});

describe('practice-session: reproducción', () => {
  it('a 2 velas/s pide 1 vela cada 500 ms', async () => {
    const { session, raw, timer } = await setupReady();
    const spy = vi.spyOn(raw, 'advance');
    session.togglePlay();
    await flush();
    expect(session.getState().playing).toBe(true);
    expect(spy).toHaveBeenLastCalledWith(expect.any(String), { fromStep: 0, count: 1, timeframe: '15m' });
    expect(timer.pending().map((p) => p.ms)).toEqual([500]);
    await timer.fire();
    expect(spy).toHaveBeenLastCalledWith(expect.any(String), { fromStep: 1, count: 1, timeframe: '15m' });
    expect(session.getState().step).toBe(2);
  });

  it('a 20 velas/s pide 2 velas cada 100 ms', async () => {
    const { session, raw, timer } = await setupReady();
    const spy = vi.spyOn(raw, 'advance');
    session.faster();
    session.faster();
    session.faster();
    expect(session.getState().speed).toBe(20);
    session.togglePlay();
    await flush();
    expect(spy).toHaveBeenLastCalledWith(expect.any(String), { fromStep: 0, count: 2, timeframe: '15m' });
    expect(timer.pending().map((p) => p.ms)).toEqual([100]);
    await timer.fire();
    expect(session.getState().step).toBe(4);
  });

  it('nunca hay dos pedidos a la vez: el siguiente se programa recién cuando vuelve el anterior', async () => {
    const gate = deferred<void>();
    let concurrent = 0;
    let maxConcurrent = 0;
    const { session, timer } = await setupReady({}, (raw) => ({
      ...raw,
      advance: async (id, body) => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        try {
          await gate.promise;
          return await raw.advance(id, body);
        } finally {
          concurrent -= 1;
        }
      },
    }));
    session.togglePlay();
    await flush();
    expect(session.getState().inFlight).toBe(true);
    expect(timer.pending()).toHaveLength(0);
    session.togglePlay();
    session.stepOnce();
    await flush();
    gate.resolve();
    await flush();
    expect(maxConcurrent).toBe(1);
  });

  it('un pedido que tarda 300 ms a 2/s programa el siguiente a 200 ms', async () => {
    const gate = deferred<void>();
    const { session, timer, clock } = await setupReady({}, (raw) => ({
      ...raw,
      advance: async (id, body) => {
        await gate.promise;
        return raw.advance(id, body);
      },
    }));
    session.togglePlay();
    await flush();
    clock.tick(300);
    gate.resolve();
    await flush();
    expect(timer.pending().map((p) => p.ms)).toEqual([200]);
  });

  it('un pedido más lento que el intervalo programa el siguiente a 0 ms, nunca negativo', async () => {
    const gate = deferred<void>();
    const { session, timer, clock } = await setupReady({}, (raw) => ({
      ...raw,
      advance: async (id, body) => {
        await gate.promise;
        return raw.advance(id, body);
      },
    }));
    session.togglePlay();
    await flush();
    clock.tick(2000);
    gate.resolve();
    await flush();
    expect(timer.pending().map((p) => p.ms)).toEqual([0]);
  });

  it('en los extremos de velocidad no cambia', async () => {
    const { session } = await setupReady();
    expect(session.getState().speed).toBe(2);
    session.slower();
    expect(session.getState().speed).toBe(1);
    session.slower();
    expect(session.getState().speed).toBe(1);
    for (let i = 0; i < 6; i++) session.faster();
    expect(session.getState().speed).toBe(20);
  });

  it('pausar cancela el próximo pedido y no avanza más', async () => {
    const { session, raw, timer } = await setupReady();
    const spy = vi.spyOn(raw, 'advance');
    session.togglePlay();
    await flush();
    session.togglePlay();
    expect(session.getState().playing).toBe(false);
    expect(timer.pending()).toHaveLength(0);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('pause anuncia paused solo si estaba reproduciendo', async () => {
    const { session } = await setupReady();
    session.pause();
    expect(session.getState().announcement).toBeNull();
    session.togglePlay();
    await flush();
    session.pause();
    expect(session.getState()).toMatchObject({ playing: false, announcement: { kind: 'paused' } });
  });

  it('cambiar la velocidad mientras reproduce aplica al siguiente pedido', async () => {
    const { session, raw, timer } = await setupReady();
    const spy = vi.spyOn(raw, 'advance');
    session.togglePlay();
    await flush();
    session.faster();
    session.faster();
    session.faster();
    await timer.fire();
    expect(spy).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ count: 2 }));
  });
});

describe('practice-session: fin de datos', () => {
  it('con end_of_data pausa, marca atEnd, anuncia y no avanza más', async () => {
    const { session, raw, timer } = await setupReady({ runBars: 2 });
    const spy = vi.spyOn(raw, 'advance');
    session.togglePlay();
    await flush();
    await timer.fire();
    expect(session.getState()).toMatchObject({ step: 2, playing: false, atEnd: true, announcement: { kind: 'end_of_data' } });
    expect(timer.pending()).toHaveLength(0);
    const calls = spy.mock.calls.length;
    session.togglePlay();
    session.stepOnce();
    await flush();
    expect(spy).toHaveBeenCalledTimes(calls);
    expect(session.getState().playing).toBe(false);
  });

  it('un paso suelto que llega al final también marca atEnd', async () => {
    const { session } = await setupReady({ runBars: 1 });
    session.stepOnce();
    await flush();
    expect(session.getState()).toMatchObject({ step: 1, atEnd: true });
  });
});

describe('practice-session: errores al avanzar', () => {
  it('un error de red da advance_failed, sin append y sin cambiar el step', async () => {
    const { session, raw, appended } = await setupReady();
    raw.failNext(networkError());
    session.stepOnce();
    await flush();
    expect(session.getState()).toMatchObject({ notice: 'advance_failed', step: 0, inFlight: false, status: 'ready' });
    expect(appended).toHaveLength(0);
  });

  it('retry avanza si el pedido no había entrado', async () => {
    const { session, raw, appended } = await setupReady();
    raw.failNext(networkError());
    session.stepOnce();
    await flush();
    session.retry();
    await flush();
    expect(session.getState()).toMatchObject({ notice: null, step: 1 });
    expect(appended).toHaveLength(1);
  });

  it('retry resincroniza con el 409 si el pedido había entrado en el servidor', async () => {
    let lose = true;
    const { session, resets, view } = await setupReady({}, (raw) => ({
      ...raw,
      advance: async (id, body) => {
        const delta = await raw.advance(id, body);
        if (lose) {
          lose = false;
          throw networkError();
        }
        return delta;
      },
    }));
    session.stepOnce();
    await flush();
    expect(session.getState()).toMatchObject({ notice: 'advance_failed', step: 0 });
    session.retry();
    await flush();
    // el servidor ya estaba en el paso 1: el segundo pedido (fromStep 0) da 409 y se vuelve a pedir la sesión
    expect(session.getState()).toMatchObject({ notice: null, step: 1, inFlight: false });
    expect(resets).toHaveLength(2);
    expect(resets[1]?.step).toBe(1);
    expect(resets[1]?.id).toBe(view.id);
  });

  it('un 409 de fromStep mientras reproduce pausa, resincroniza y no avisa', async () => {
    const { session, raw, resets, view, appended } = await setupReady();
    await raw.advance(view.id, { fromStep: 0, count: 3, timeframe: '15m' }); // otra pestaña avanzó
    session.togglePlay();
    await flush();
    expect(session.getState()).toMatchObject({ playing: false, notice: null, step: 3, inFlight: false, announcement: null });
    expect(resets).toHaveLength(2);
    expect(appended).toHaveLength(0);
  });

  it('un 409 por paso y una vista discarded en la resincronización da not_found, pausa y no redibuja', async () => {
    const { session, raw, resets, timer, view } = await setupReady({}, (r) => ({
      ...r,
      getSession: async (id, options) => ({ ...(await r.getSession(id, options)), status: 'discarded' }),
    }));
    await raw.advance(view.id, { fromStep: 0, count: 3, timeframe: '15m' }); // otra pestaña avanzó: el próximo pedido da 409
    session.togglePlay();
    await flush();
    expect(session.getState()).toMatchObject({ status: 'not_found', playing: false, inFlight: false });
    expect(resets).toHaveLength(1); // solo el de la carga
    expect(timer.pending()).toHaveLength(0);
  });

  it('un 409 por paso y una vista finished en la resincronización da finished, sin redibujar', async () => {
    const { session, raw, resets, view } = await setupReady({}, (r) => ({
      ...r,
      getSession: async (id, options) => ({ ...(await r.getSession(id, options)), status: 'finished' }),
    }));
    await raw.advance(view.id, { fromStep: 0, count: 3, timeframe: '15m' });
    session.stepOnce();
    await flush();
    expect(session.getState()).toMatchObject({ status: 'finished', playing: false });
    expect(resets).toHaveLength(1);
  });

  it('un 409 por paso y una vista open en la resincronización redibuja y sigue ready', async () => {
    const { session, raw, resets, view } = await setupReady();
    await raw.advance(view.id, { fromStep: 0, count: 3, timeframe: '15m' });
    session.stepOnce();
    await flush();
    expect(session.getState()).toMatchObject({ status: 'ready', step: 3, notice: null });
    expect(resets).toHaveLength(2);
  });

  it('si el getSession de la resincronización falla, da advance_failed', async () => {
    const { session, raw, view } = await setupReady({}, (r) => ({ ...r, getSession: () => Promise.reject(networkError()) }));
    await raw.advance(view.id, { fromStep: 0, count: 3, timeframe: '15m' });
    session.togglePlay();
    await flush();
    expect(session.getState()).toMatchObject({ playing: false, notice: 'advance_failed', inFlight: false, step: 0 });
  });

  it('un error de red mientras reproduce pausa y avisa, sin programar más pedidos', async () => {
    const { session, raw, timer } = await setupReady();
    raw.failNext(networkError());
    session.togglePlay();
    await flush();
    expect(session.getState()).toMatchObject({ playing: false, notice: 'advance_failed', step: 0 });
    expect(timer.pending()).toHaveLength(0);
  });

  it('un 409 SESSION_FINISHED da finished', async () => {
    const { session, raw, view } = await setupReady();
    await raw.finish(view.id);
    session.stepOnce();
    await flush();
    expect(session.getState().status).toBe('finished');
  });

  it('un 409 SESSION_DISCARDED da not_found', async () => {
    const { session, raw, view } = await setupReady();
    await raw.discard(view.id);
    session.stepOnce();
    await flush();
    expect(session.getState().status).toBe('not_found');
  });

  it('un 404 da not_found', async () => {
    const { session, raw } = await setupReady();
    raw.failNext(httpError(404, 'SESSION_NOT_FOUND'));
    session.stepOnce();
    await flush();
    expect(session.getState().status).toBe('not_found');
  });

  it('un 500 da advance_failed', async () => {
    const { session, raw } = await setupReady();
    raw.failNext(httpError(500, 'INTERNAL'));
    session.stepOnce();
    await flush();
    expect(session.getState()).toMatchObject({ status: 'ready', notice: 'advance_failed' });
  });
});

describe('practice-session: terminar', () => {
  it('si sale bien, pasa a finished', async () => {
    const { session } = await setupReady();
    await session.finish();
    expect(session.getState().status).toBe('finished');
  });

  it('un error de red da finish_failed y retry lo repite', async () => {
    const { session, raw } = await setupReady();
    raw.failNext(networkError());
    await session.finish();
    expect(session.getState()).toMatchObject({ status: 'ready', notice: 'finish_failed' });
    session.retry();
    await flush();
    expect(session.getState()).toMatchObject({ status: 'finished', notice: null });
  });

  it('dos llamadas seguidas hacen un solo pedido', async () => {
    const gate = deferred<void>();
    const finish = vi.fn();
    const { session } = await setupReady({}, (raw) => ({
      ...raw,
      finish: async (id) => {
        finish();
        await gate.promise;
        return raw.finish(id);
      },
    }));
    const first = session.finish();
    const second = session.finish();
    gate.resolve();
    await Promise.all([first, second]);
    expect(finish).toHaveBeenCalledTimes(1);
    expect(session.getState().status).toBe('finished');
  });

  it('pausa la reproducción', async () => {
    const { session, timer } = await setupReady();
    session.togglePlay();
    await flush();
    expect(session.getState().playing).toBe(true);
    await session.finish();
    expect(session.getState().playing).toBe(false);
    expect(timer.pending()).toHaveLength(0);
  });

  it('un 409 SESSION_DISCARDED al terminar da not_found', async () => {
    const { session, raw, view } = await setupReady();
    await raw.discard(view.id);
    await session.finish();
    expect(session.getState().status).toBe('not_found');
  });
});

describe('practice-session: resumen', () => {
  it('sale de la última vela de 15m y de la última de 1h', async () => {
    const { session, view } = await setupReady();
    const last15m = view.candles['15m'].at(-1)!;
    const last1h = view.candles['1h'].at(-1)!;
    expect(session.getState().summary).toEqual({ price: last15m.c, rsi15m: last15m.indicators.rsi, adx1h: last1h.indicators.adx });
  });

  it('después de avanzar usa las velas nuevas, no las del arranque', async () => {
    const { session, raw, view } = await setupReady();
    session.faster();
    session.faster();
    session.faster();
    session.togglePlay();
    await flush();
    session.pause();
    const fresh = await raw.getSession(view.id);
    const last15m = fresh.candles['15m'].at(-1)!;
    const last1h = fresh.candles['1h'].at(-1)!;
    expect(session.getState().summary).toEqual({ price: last15m.c, rsi15m: last15m.indicators.rsi, adx1h: last1h.indicators.adx });
  });

  it('con una vista sin velas el resumen es null y no inventa valores', async () => {
    const { session, view } = await setup();
    await session.load(view.id, { ...view, candles: { '15m': [], '1h': [] } });
    expect(session.getState().summary).toBeNull();
  });

  it('sin velas de 1h el adx1h es null', async () => {
    const { session, view } = await setup();
    await session.load(view.id, { ...view, candles: { '15m': view.candles['15m'], '1h': [] } });
    expect(session.getState().summary).toMatchObject({ price: view.candles['15m'].at(-1)?.c, adx1h: null });
  });
});

describe('practice-session: estado y suscripción', () => {
  it('getState mantiene la misma referencia si no hubo cambios', async () => {
    const { session } = await setupReady();
    const before = session.getState();
    expect(session.getState()).toBe(before);
    session.pause(); // no estaba reproduciendo
    session.retry(); // nada que repetir
    expect(session.getState()).toBe(before);
  });

  it('subscribe notifica cada cambio y deja de notificar al cancelar', async () => {
    const { session } = await setupReady();
    const listener = vi.fn();
    const unsubscribe = session.subscribe(listener);
    session.faster();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(session.getState().speed).toBe(5);
    unsubscribe();
    session.faster();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('la velocidad elegida se mantiene al cargar otra sesión', async () => {
    const { session, view } = await setupReady();
    session.faster();
    await session.load(view.id, view);
    expect(session.getState().speed).toBe(5);
  });

  it('antes de cargar, avanzar y reproducir no hacen nada', async () => {
    const raw = createFakeApi();
    const spy = vi.spyOn(raw, 'advance');
    const { charts } = createCharts();
    const session = createPracticeSession({ api: raw, charts, timer: createFakeTimer(), clock: createFakeClock() });
    session.stepOnce();
    session.togglePlay();
    await flush();
    expect(spy).not.toHaveBeenCalled();
    expect(session.getState().playing).toBe(false);
  });
});
