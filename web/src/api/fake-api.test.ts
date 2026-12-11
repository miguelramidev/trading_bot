// Prueba la API falsa del panel de práctica (`createFakeApi`): que sus salidas cumplan el contrato, que respete los mismos errores
// que el servidor (409, 404, 400), el avance por temporalidad, el cambio de horario, la paginación y que nunca muestre velas del futuro.
import { describe, expect, it } from 'vitest';
import { sessionDelta, sessionList, sessionView, type SessionView } from '../../../src/practice/contract';
import { createFakeApi } from './fake-api';
import { ERROR_CODES, isApiErrorCode, PracticeApiError } from './practice-api';

async function httpFailure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(PracticeApiError);
    return (e as PracticeApiError).failure;
  }
  throw new Error('se esperaba un rechazo');
}

const lastBar = (view: SessionView) => view.candles['15m'][view.candles['15m'].length - 1]!;

describe('createFakeApi: contrato', () => {
  it('toda salida cumple los esquemas del contrato', async () => {
    const api = createFakeApi({ seed: 5 });
    const created = await api.createSession();
    expect(sessionView.safeParse(created).success).toBe(true);
    expect(sessionView.safeParse(await api.getSession(created.id)).success).toBe(true);
    const delta = await api.advance(created.id, { fromStep: 0, count: 10, timeframe: '1h' });
    expect(sessionDelta.safeParse(delta).success).toBe(true);
    expect(sessionList.safeParse(await api.listSessions({})).success).toBe(true);
    expect(sessionView.safeParse(await api.finish(created.id)).success).toBe(true);
    expect(sessionList.safeParse(await api.listSessions({ status: 'finished' })).success).toBe(true);
  });

  it('la sesión nueva empieza en step 0 y abierta, con historia y velas de 1h', async () => {
    const view = await createFakeApi().createSession();
    expect(view).toMatchObject({ seq: 1, status: 'open', step: 0, atEnd: false, symbol: 'BTCUSDT', repeated: false });
    expect(view.candles['15m'].length).toBeGreaterThan(1000);
    expect(view.candles['1h'].length).toBeGreaterThan(100);
  });
});

describe('createFakeApi: sesiones', () => {
  it('crear con una sesión abierta da 409 OPEN_SESSION_EXISTS con el sessionId', async () => {
    const api = createFakeApi();
    const first = await api.createSession();
    const failure = await httpFailure(api.createSession());
    expect(failure).toEqual({ kind: 'http', status: 409, code: 'OPEN_SESSION_EXISTS', sessionId: first.id });
  });

  it('descartar y crear de nuevo da seq 2', async () => {
    const api = createFakeApi();
    const first = await api.createSession();
    await api.discard(first.id);
    const second = await api.createSession();
    expect(second.seq).toBe(2);
    expect(second.id).not.toBe(first.id);
  });

  it('terminar y crear de nuevo también da seq 2', async () => {
    const api = createFakeApi();
    const first = await api.createSession();
    await api.finish(first.id);
    expect((await api.createSession()).seq).toBe(2);
  });

  it('una sesión que no existe da 404 SESSION_NOT_FOUND en cada método', async () => {
    const api = createFakeApi();
    const expected = { kind: 'http', status: 404, code: ERROR_CODES.notFound, sessionId: null };
    expect(await httpFailure(api.getSession('nada'))).toEqual(expected);
    expect(await httpFailure(api.advance('nada', { fromStep: 0, count: 1, timeframe: '15m' }))).toEqual(expected);
    expect(await httpFailure(api.finish('nada'))).toEqual(expected);
    expect(await httpFailure(api.discard('nada'))).toEqual(expected);
  });

  it('isRepeated marca las sesiones que corresponden', async () => {
    const api = createFakeApi({ isRepeated: (seq) => seq === 2 });
    const first = await api.createSession();
    await api.discard(first.id);
    const second = await api.createSession();
    expect(first.repeated).toBe(false);
    expect(second.repeated).toBe(true);
    const list = await api.listSessions({});
    expect(list.items.map((i) => [i.seq, i.repeated])).toEqual([
      [2, true],
      [1, false],
    ]);
  });

  it('la misma semilla da las mismas velas', async () => {
    const a = await createFakeApi({ seed: 42 }).createSession();
    const b = await createFakeApi({ seed: 42 }).createSession();
    const c = await createFakeApi({ seed: 43 }).createSession();
    expect(a.candles).toEqual(b.candles);
    expect(a.startBarT).toBe(b.startBarT);
    expect(a.candles['15m']).not.toEqual(c.candles['15m']);
  });

  it('reveal es null en una abierta y en una descartada, y está presente en una terminada', async () => {
    const api = createFakeApi();
    const first = await api.createSession();
    expect(first.reveal).toBeNull();
    await api.discard(first.id);
    expect((await api.getSession(first.id)).reveal).toBeNull();
    const second = await api.createSession();
    const finished = await api.finish(second.id);
    expect(finished.status).toBe('finished');
    expect(finished.reveal).toEqual({
      startedAt: expect.any(String) as string,
      endedAt: expect.any(String) as string,
      firstVisibleAt: expect.any(String) as string,
    });
    expect((await api.getSession(second.id)).reveal).not.toBeNull();
  });

  it('finish es idempotente y discard también', async () => {
    const api = createFakeApi();
    const s = await api.createSession();
    await api.finish(s.id);
    expect((await api.finish(s.id)).status).toBe('finished');
    const t = await api.createSession();
    await api.discard(t.id);
    await expect(api.discard(t.id)).resolves.toBeUndefined();
  });

  it('terminar una descartada da 409 SESSION_DISCARDED y descartar una terminada da 409 SESSION_FINISHED', async () => {
    const api = createFakeApi();
    const a = await api.createSession();
    await api.discard(a.id);
    expect(await httpFailure(api.finish(a.id))).toMatchObject({ status: 409, code: ERROR_CODES.discarded });
    const b = await api.createSession();
    await api.finish(b.id);
    expect(await httpFailure(api.discard(b.id))).toMatchObject({ status: 409, code: ERROR_CODES.finished });
  });
});

describe('createFakeApi: avanzar', () => {
  it('avanzar 15m suma esas velas y el step', async () => {
    const api = createFakeApi({ seed: 9 });
    const s = await api.createSession();
    const delta = await api.advance(s.id, { fromStep: 0, count: 6, timeframe: '15m' });
    expect(delta.step).toBe(6);
    expect(delta.appended['15m']).toHaveLength(6);
    expect(delta.stop).toBeNull();
    const view = await api.getSession(s.id);
    expect(view.step).toBe(6);
    expect(view.candles['15m']).toHaveLength(s.candles['15m'].length + 6);
  });

  it('un fromStep viejo da 409 SESSION_STEP_MISMATCH y no mueve la sesión', async () => {
    const api = createFakeApi();
    const s = await api.createSession();
    await api.advance(s.id, { fromStep: 0, count: 4, timeframe: '15m' });
    const failure = await httpFailure(api.advance(s.id, { fromStep: 0, count: 4, timeframe: '15m' }));
    expect(failure).toMatchObject({ kind: 'http', status: 409, code: 'SESSION_STEP_MISMATCH' });
    expect((await api.getSession(s.id)).step).toBe(4);
  });

  it('un fromStep del futuro también da 409', async () => {
    const api = createFakeApi();
    const s = await api.createSession();
    expect(await httpFailure(api.advance(s.id, { fromStep: 3, count: 1, timeframe: '15m' }))).toMatchObject({ status: 409, code: ERROR_CODES.stepMismatch });
  });

  it('avanzar una terminada da 409 SESSION_FINISHED', async () => {
    const api = createFakeApi();
    const s = await api.createSession();
    await api.finish(s.id);
    expect(await httpFailure(api.advance(s.id, { fromStep: 0, count: 1, timeframe: '15m' }))).toMatchObject({ status: 409, code: ERROR_CODES.finished });
  });

  it('avanzar una descartada da 409 SESSION_DISCARDED', async () => {
    const api = createFakeApi();
    const s = await api.createSession();
    await api.discard(s.id);
    expect(await httpFailure(api.advance(s.id, { fromStep: 0, count: 1, timeframe: '15m' }))).toMatchObject({ status: 409, code: ERROR_CODES.discarded });
  });

  it('un count por encima del tope da 400, y el tope exacto se acepta', async () => {
    const api = createFakeApi();
    const s = await api.createSession();
    expect(await httpFailure(api.advance(s.id, { fromStep: 0, count: 673, timeframe: '15m' }))).toMatchObject({ status: 400 });
    expect(await httpFailure(api.advance(s.id, { fromStep: 0, count: 169, timeframe: '1h' }))).toMatchObject({ status: 400 });
    expect((await api.advance(s.id, { fromStep: 0, count: 672, timeframe: '15m' })).step).toBe(672);
  });

  it('un count de 0, negativo o con decimales da 400', async () => {
    const api = createFakeApi();
    const s = await api.createSession();
    for (const count of [0, -1, 1.5]) {
      expect(await httpFailure(api.advance(s.id, { fromStep: 0, count, timeframe: '15m' }))).toMatchObject({ status: 400 });
    }
  });

  it('1h desde mitad de hora llega al cierre de esa hora', async () => {
    // Se busca una semilla cuya vela 0 no cierre en punto, para que haya mitad de hora.
    let found = false;
    for (let seed = 1; seed < 50 && !found; seed++) {
      const api = createFakeApi({ seed });
      const s = await api.createSession();
      const closeT = s.startBarT + 900;
      const rest = closeT % 3600;
      if (rest === 0) continue;
      found = true;
      const delta = await api.advance(s.id, { fromStep: 0, count: 1, timeframe: '1h' });
      const last = delta.appended['15m'][delta.appended['15m'].length - 1]!;
      expect((last.t + 900) % 3600).toBe(0);
      expect(delta.appended['15m']).toHaveLength((3600 - rest) / 900);
      expect(delta.appended['1h']).toHaveLength(1);
      expect(delta.appended['1h'][0]!.t + 3600).toBe(last.t + 900);
    }
    expect(found).toBe(true);
  });

  it('1h de N horas deja siempre el cursor en un cierre de hora', async () => {
    const api = createFakeApi({ seed: 11 });
    const s = await api.createSession();
    const delta = await api.advance(s.id, { fromStep: 0, count: 5, timeframe: '1h' });
    const last = delta.appended['15m'][delta.appended['15m'].length - 1]!;
    expect((last.t + 900) % 3600).toBe(0);
    expect(delta.appended['1h'].length).toBeGreaterThanOrEqual(5);
  });

  it('el recorte al final trae stop end_of_data, y el pedido siguiente vuelve vacío', async () => {
    const api = createFakeApi({ seed: 4, runBars: 100 });
    const s = await api.createSession();
    const first = await api.advance(s.id, { fromStep: 0, count: 300, timeframe: '15m' });
    expect(first.step).toBe(100);
    expect(first.appended['15m']).toHaveLength(100);
    expect(first.stop).toEqual({ reason: 'end_of_data' });
    expect((await api.getSession(s.id)).atEnd).toBe(true);
    const second = await api.advance(s.id, { fromStep: 100, count: 5, timeframe: '15m' });
    expect(second).toEqual({ step: 100, appended: { '15m': [], '1h': [] }, stop: { reason: 'end_of_data' } });
  });

  it('el recorte al final con 1h también frena en end_of_data', async () => {
    const api = createFakeApi({ seed: 4, runBars: 100 });
    const s = await api.createSession();
    const delta = await api.advance(s.id, { fromStep: 0, count: 168, timeframe: '1h' });
    expect(delta.step).toBeLessThanOrEqual(100);
    expect(delta.stop).toEqual({ reason: 'end_of_data' });
  });

  it('m salta 60 en afterStep y queda siempre entre 0 y 1439', async () => {
    const api = createFakeApi({ seed: 6, runBars: 400, dstShift: { afterStep: 8, minutes: 60 } });
    const s = await api.createSession();
    await api.advance(s.id, { fromStep: 0, count: 400, timeframe: '15m' });
    const bars = (await api.getSession(s.id)).candles['15m'];
    const diffs = bars.slice(1).map((b, i) => (b.m - bars[i]!.m + 1440) % 1440);
    expect(diffs.filter((d) => d === 75)).toHaveLength(1);
    expect(diffs.filter((d) => d === 15)).toHaveLength(diffs.length - 1);
    const jump = diffs.indexOf(75) + 1;
    expect(bars[jump]!.t).toBe(s.startBarT + 8 * 900);
    expect(bars.every((b) => b.m >= 0 && b.m <= 1439 && Number.isInteger(b.m))).toBe(true);
  });

  it('con dstShift null no hay salto en m', async () => {
    const api = createFakeApi({ seed: 6, runBars: 300, dstShift: null });
    const s = await api.createSession();
    await api.advance(s.id, { fromStep: 0, count: 300, timeframe: '15m' });
    const bars = (await api.getSession(s.id)).candles['15m'];
    const diffs = bars.slice(1).map((b, i) => (b.m - bars[i]!.m + 1440) % 1440);
    expect(new Set(diffs)).toEqual(new Set([15]));
  });

  it('truncated es true en una sesión larga y el GET trae a lo sumo 3000 velas', async () => {
    const api = createFakeApi({ seed: 8 });
    const s = await api.createSession();
    expect(s.truncated).toEqual({ '15m': false, '1h': false });
    await api.advance(s.id, { fromStep: 0, count: 672, timeframe: '15m' });
    await api.advance(s.id, { fromStep: 672, count: 672, timeframe: '15m' });
    const view = await api.getSession(s.id);
    expect(view.truncated['15m']).toBe(true);
    expect(view.candles['15m']).toHaveLength(3000);
    expect(lastBar(view).t).toBe(view.startBarT + 1344 * 900);
    expect(sessionView.safeParse(view).success).toBe(true);
  });
});

describe('createFakeApi: failNext', () => {
  it('el próximo pedido falla con ese error y los siguientes siguen bien', async () => {
    const api = createFakeApi();
    const error = new PracticeApiError({ kind: 'network' });
    api.failNext(error);
    await expect(api.createSession()).rejects.toBe(error);
    await expect(api.createSession()).resolves.toMatchObject({ seq: 1 });
  });

  it('funciona con cualquier método y respeta el orden de la cola', async () => {
    const api = createFakeApi();
    const s = await api.createSession();
    const e1 = new PracticeApiError({ kind: 'contract' });
    const e2 = new PracticeApiError({ kind: 'http', status: 500, code: 'X', sessionId: null });
    api.failNext(e1);
    api.failNext(e2);
    await expect(api.listSessions({})).rejects.toBe(e1);
    await expect(api.advance(s.id, { fromStep: 0, count: 1, timeframe: '15m' })).rejects.toBe(e2);
    await expect(api.getSession(s.id)).resolves.toMatchObject({ step: 0 });
  });

  it('un fallo forzado no cambia el estado de la sesión', async () => {
    const api = createFakeApi();
    const s = await api.createSession();
    api.failNext(new PracticeApiError({ kind: 'network' }));
    await expect(api.advance(s.id, { fromStep: 0, count: 4, timeframe: '15m' })).rejects.toBeInstanceOf(PracticeApiError);
    expect((await api.getSession(s.id)).step).toBe(0);
  });

  it('isApiErrorCode reconoce los errores de la API falsa', async () => {
    const api = createFakeApi();
    await api.createSession();
    try {
      await api.createSession();
    } catch (e) {
      expect(isApiErrorCode(e, ERROR_CODES.openSessionExists)).toBe(true);
    }
  });
});

describe('createFakeApi: lista', () => {
  async function apiWithSessions(n: number) {
    const api = createFakeApi({ runBars: 50 });
    for (let i = 0; i < n; i++) {
      const s = await api.createSession();
      if (i % 2 === 0) await api.discard(s.id);
      else await api.finish(s.id);
    }
    return api;
  }

  it('una lista vacía devuelve items [] y nextBefore null', async () => {
    expect(await createFakeApi().listSessions({})).toEqual({ items: [], nextBefore: null });
  });

  it('ordena de la más nueva a la más vieja', async () => {
    const api = await apiWithSessions(3);
    expect((await api.listSessions({})).items.map((i) => i.seq)).toEqual([3, 2, 1]);
  });

  it('pagina con limit y nextBefore sin repetir ni saltear sesiones', async () => {
    const api = await apiWithSessions(5);
    const page1 = await api.listSessions({ limit: 2 });
    expect(page1.items.map((i) => i.seq)).toEqual([5, 4]);
    expect(page1.nextBefore).not.toBeNull();
    const page2 = await api.listSessions({ limit: 2, before: page1.nextBefore! });
    expect(page2.items.map((i) => i.seq)).toEqual([3, 2]);
    const page3 = await api.listSessions({ limit: 2, before: page2.nextBefore! });
    expect(page3.items.map((i) => i.seq)).toEqual([1]);
    expect(page3.nextBefore).toBeNull();
  });

  it('la última página exacta no deja nextBefore', async () => {
    const api = await apiWithSessions(4);
    expect((await api.listSessions({ limit: 4 })).nextBefore).toBeNull();
  });

  it('filtra por status', async () => {
    const api = await apiWithSessions(4);
    const finished = await api.listSessions({ status: 'finished' });
    expect(finished.items.map((i) => i.seq)).toEqual([4, 2]);
    expect(finished.items.every((i) => i.status === 'finished' && i.finishedAt !== null)).toBe(true);
    expect((await api.listSessions({ status: 'open' })).items).toEqual([]);
  });

  it('una sesión abierta tiene finishedAt null', async () => {
    const api = createFakeApi();
    await api.createSession();
    expect((await api.listSessions({})).items[0]).toMatchObject({ status: 'open', finishedAt: null, step: 0 });
  });
});

describe('createFakeApi: sin futuro', () => {
  const noFuture = (view: SessionView) => {
    const cursorT = view.startBarT + view.step * 900;
    expect(lastBar(view).t).toBe(cursorT);
    expect(view.candles['15m'].every((b) => b.t <= cursorT)).toBe(true);
    // Una vela de 1h solo está si cerró: su apertura más 3600 s no pasa del cierre de la última vela de 15m.
    expect(view.candles['1h'].every((b) => b.t + 3600 <= cursorT + 900)).toBe(true);
  };

  it('ninguna vela tiene t posterior al cursor, al crear y después de cada avance', async () => {
    const api = createFakeApi({ seed: 21 });
    const s = await api.createSession();
    noFuture(s);
    let step = 0;
    for (const [count, timeframe] of [[3, '15m'], [2, '1h'], [7, '15m'], [1, '1h']] as const) {
      const delta = await api.advance(s.id, { fromStep: step, count, timeframe });
      step = delta.step;
      const view = await api.getSession(s.id);
      noFuture(view);
      const cursorT = view.startBarT + step * 900;
      expect(delta.appended['15m'].every((b) => b.t <= cursorT)).toBe(true);
      expect(delta.appended['1h'].every((b) => b.t + 3600 <= cursorT + 900)).toBe(true);
    }
  });

  it('los indicadores de una vela no cambian cuando se revelan velas nuevas', async () => {
    const api = createFakeApi({ seed: 21 });
    const s = await api.createSession();
    await api.advance(s.id, { fromStep: 0, count: 48, timeframe: '15m' });
    const later = await api.getSession(s.id);
    expect(later.candles['15m'].slice(0, s.candles['15m'].length)).toEqual(s.candles['15m']);
    expect(later.candles['1h'].slice(0, s.candles['1h'].length)).toEqual(s.candles['1h']);
  });

  it('lo que trae advance coincide con lo que después muestra getSession', async () => {
    const api = createFakeApi({ seed: 21 });
    const s = await api.createSession();
    const delta = await api.advance(s.id, { fromStep: 0, count: 10, timeframe: '1h' });
    const view = await api.getSession(s.id);
    expect(view.candles['15m'].slice(-delta.appended['15m'].length)).toEqual(delta.appended['15m']);
    expect(view.candles['1h'].slice(-delta.appended['1h'].length)).toEqual(delta.appended['1h']);
  });

  it('con la sesión terminada no se ve más de lo que se había avanzado', async () => {
    const api = createFakeApi({ seed: 21 });
    const s = await api.createSession();
    await api.advance(s.id, { fromStep: 0, count: 8, timeframe: '15m' });
    const finished = await api.finish(s.id);
    noFuture(finished);
    expect(finished.step).toBe(8);
  });
});
