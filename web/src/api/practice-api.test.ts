// Prueba el cliente real de la API del panel de práctica (`createHttpApi`) con un `fetch` falso: respuestas válidas, errores de contrato,
// errores HTTP tipados, red caída, tiempo límite, cancelación y la forma exacta de los pedidos.
import { describe, expect, it, vi } from 'vitest';
import { createFakeApi } from './fake-api';
import { createHttpApi, ERROR_CODES, isApiErrorCode, PracticeApiError, UNKNOWN_ERROR_CODE } from './practice-api';

/** Una sesión válida sacada de la API falsa (que cumple el contrato), para que el `fetch` falso la devuelva. */
async function validView() {
  return createFakeApi({ seed: 3, runBars: 100 }).createSession();
}

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const errorBody = (code: string, sessionId?: string) => ({ error: { code, message: 'texto técnico', ...(sessionId ? { sessionId } : {}) } });

function apiWith(fn: (url: string, init: RequestInit) => Response | Promise<Response>, timeoutMs?: number) {
  const fetchMock = vi.fn((url: string, init: RequestInit) => Promise.resolve().then(() => fn(url, init)));
  const api = createHttpApi({ fetch: fetchMock as unknown as typeof fetch, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  return { api, fetchMock };
}

async function failureOf(promise: Promise<unknown>): Promise<PracticeApiError> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(PracticeApiError);
    return e as PracticeApiError;
  }
  throw new Error('se esperaba un rechazo y la promesa se resolvió');
}

describe('createHttpApi: respuestas válidas', () => {
  it('devuelve la sesión cuando la respuesta cumple el contrato', async () => {
    const view = await validView();
    const { api } = apiWith(() => jsonResponse(view));
    await expect(api.createSession()).resolves.toEqual(view);
  });

  it('getSession pide GET a la ruta de la sesión', async () => {
    const view = await validView();
    const { api, fetchMock } = apiWith(() => jsonResponse(view));
    await api.getSession(view.id);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(`/api/sessions/${view.id}`);
    expect(init?.method).toBe('GET');
  });
});

describe('createHttpApi: errores de contrato', () => {
  it('un campo faltante en un 200 es un error contract', async () => {
    const broken: Record<string, unknown> = { ...(await validView()) };
    delete broken.step;
    const { api } = apiWith(() => jsonResponse(broken));
    expect((await failureOf(api.createSession())).failure).toEqual({ kind: 'contract' });
  });

  it('un campo de más en un 200 es un error contract', async () => {
    const view = await validView();
    const { api } = apiWith(() => jsonResponse({ ...view, openTime: 123 }));
    expect((await failureOf(api.getSession(view.id))).failure).toEqual({ kind: 'contract' });
  });

  it('un campo de más dentro de una vela es un error contract', async () => {
    const view = await validView();
    const first = view.candles['15m'][0];
    const broken = { ...view, candles: { ...view.candles, '15m': [{ ...first, openTime: 1 }] } };
    const { api } = apiWith(() => jsonResponse(broken));
    expect((await failureOf(api.getSession(view.id))).failure).toEqual({ kind: 'contract' });
  });

  it('JSON roto en un 200 es un error contract', async () => {
    const { api } = apiWith(() => new Response('{"id": ', { status: 200 }));
    expect((await failureOf(api.createSession())).failure).toEqual({ kind: 'contract' });
  });

  it('una respuesta de advance que no cumple el contrato es un error contract', async () => {
    const { api } = apiWith(() => jsonResponse({ step: -1, appended: { '15m': [], '1h': [] }, stop: null }));
    expect((await failureOf(api.advance('x', { fromStep: 0, count: 1, timeframe: '15m' }))).failure).toEqual({ kind: 'contract' });
  });

  it('una lista con un ítem inválido es un error contract', async () => {
    const { api } = apiWith(() => jsonResponse({ items: [{ id: 'a' }], nextBefore: null }));
    expect((await failureOf(api.listSessions({}))).failure).toEqual({ kind: 'contract' });
  });
});

describe('createHttpApi: errores HTTP', () => {
  it('409 OPEN_SESSION_EXISTS lleva el sessionId de la sesión abierta', async () => {
    const { api } = apiWith(() => jsonResponse(errorBody(ERROR_CODES.openSessionExists, 'abc-123'), 409));
    const error = await failureOf(api.createSession());
    expect(error.failure).toEqual({ kind: 'http', status: 409, code: 'OPEN_SESSION_EXISTS', sessionId: 'abc-123' });
    expect(isApiErrorCode(error, ERROR_CODES.openSessionExists)).toBe(true);
    expect(isApiErrorCode(error, ERROR_CODES.stepMismatch)).toBe(false);
  });

  it('409 SESSION_STEP_MISMATCH es un error http con su código y sessionId null', async () => {
    const { api } = apiWith(() => jsonResponse(errorBody(ERROR_CODES.stepMismatch), 409));
    const error = await failureOf(api.advance('s1', { fromStep: 0, count: 1, timeframe: '15m' }));
    expect(error.failure).toEqual({ kind: 'http', status: 409, code: 'SESSION_STEP_MISMATCH', sessionId: null });
  });

  it('404 es un error http con el código SESSION_NOT_FOUND', async () => {
    const { api } = apiWith(() => jsonResponse(errorBody(ERROR_CODES.notFound), 404));
    const error = await failureOf(api.getSession('nada'));
    expect(error.failure).toEqual({ kind: 'http', status: 404, code: 'SESSION_NOT_FOUND', sessionId: null });
  });

  it('un código que el cliente no conoce llega igual en failure.code', async () => {
    const { api } = apiWith(() => jsonResponse(errorBody('ALGO_NUEVO'), 500));
    expect((await failureOf(api.createSession())).failure).toMatchObject({ kind: 'http', status: 500, code: 'ALGO_NUEVO' });
  });

  it('un error con cuerpo que no es JSON da UNKNOWN_ERROR_CODE', async () => {
    const { api } = apiWith(() => new Response('<html>Bad Gateway</html>', { status: 502 }));
    expect((await failureOf(api.createSession())).failure).toEqual({ kind: 'http', status: 502, code: UNKNOWN_ERROR_CODE, sessionId: null });
  });

  it('un error con JSON que no tiene el formato de error da UNKNOWN_ERROR_CODE', async () => {
    const { api } = apiWith(() => jsonResponse({ oops: true }, 500));
    expect((await failureOf(api.createSession())).failure).toMatchObject({ kind: 'http', status: 500, code: UNKNOWN_ERROR_CODE });
  });

  it('un error con cuerpo vacío da UNKNOWN_ERROR_CODE', async () => {
    const { api } = apiWith(() => new Response('', { status: 503 }));
    expect((await failureOf(api.finish('s1'))).failure).toMatchObject({ kind: 'http', status: 503, code: UNKNOWN_ERROR_CODE });
  });

  it('un 401 se reporta como error http con su status', async () => {
    const { api } = apiWith(() => jsonResponse(errorBody('UNAUTHORIZED'), 401));
    expect((await failureOf(api.listSessions({}))).failure).toMatchObject({ kind: 'http', status: 401 });
  });

  it('isApiErrorCode es false con errores que no son de la API', () => {
    expect(isApiErrorCode(new Error('x'), 'X')).toBe(false);
    expect(isApiErrorCode(new PracticeApiError({ kind: 'network' }), 'X')).toBe(false);
    expect(isApiErrorCode(undefined, 'X')).toBe(false);
  });
});

describe('createHttpApi: red, tiempo límite y cancelación', () => {
  it('un fetch que rechaza es un error network', async () => {
    const { api } = apiWith(() => {
      throw new TypeError('Failed to fetch');
    });
    expect((await failureOf(api.getSession('s1'))).failure).toEqual({ kind: 'network' });
  });

  it('un cuerpo que se corta al leerlo es un error network', async () => {
    const { api } = apiWith(() => {
      const res = new Response('x');
      vi.spyOn(res, 'text').mockRejectedValue(new TypeError('terminated'));
      return res;
    });
    expect((await failureOf(api.getSession('s1'))).failure).toEqual({ kind: 'network' });
  });

  // `AbortSignal.timeout` usa el temporizador nativo, que los relojes falsos de Vitest no controlan: se usa un límite real de 20 ms.
  it('pasa el tiempo límite sin respuesta: error network', async () => {
    const { api } = apiWith(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
        }),
      20,
    );
    expect((await failureOf(api.createSession())).failure).toEqual({ kind: 'network' });
  });

  it('cancelar con signal relanza el motivo de la cancelación, no un PracticeApiError', async () => {
    const controller = new AbortController();
    const reason = new DOMException('el usuario se fue', 'AbortError');
    const { api } = apiWith(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
        }),
    );
    const pending = api.getSession('s1', { signal: controller.signal });
    await new Promise((r) => setTimeout(r, 0));
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });

  it('con un signal ya cancelado no devuelve un error de red', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelado antes');
    controller.abort(reason);
    const { api } = apiWith((_url, init) => {
      if (init.signal?.aborted) throw init.signal.reason;
      return jsonResponse({});
    });
    await expect(api.listSessions({}, { signal: controller.signal })).rejects.toBe(reason);
  });
});

describe('createHttpApi: forma de los pedidos', () => {
  it('createSession es POST con Content-Type application/json y cuerpo {}', async () => {
    const view = await validView();
    const { api, fetchMock } = apiWith(() => jsonResponse(view));
    await api.createSession();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/sessions');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init?.body).toBe('{}');
  });

  it('advance manda fromStep, count y timeframe en el cuerpo', async () => {
    const { api, fetchMock } = apiWith(() => jsonResponse({ step: 5, appended: { '15m': [], '1h': [] }, stop: null }));
    await api.advance('s1', { fromStep: 4, count: 3, timeframe: '1h' });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/sessions/s1/advance');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init?.body as string)).toEqual({ fromStep: 4, count: 3, timeframe: '1h' });
  });

  it('finish es POST con cuerpo {} y devuelve la vista', async () => {
    const api0 = createFakeApi({ seed: 2, runBars: 50 });
    const created = await api0.createSession();
    const finished = await api0.finish(created.id);
    const { api, fetchMock } = apiWith(() => jsonResponse(finished));
    await expect(api.finish(created.id)).resolves.toEqual(finished);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(`/api/sessions/${created.id}/finish`);
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{}');
  });

  it('discard acepta un 204 sin cuerpo', async () => {
    const { api, fetchMock } = apiWith(() => new Response(null, { status: 204 }));
    await expect(api.discard('s1')).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/sessions/s1/discard');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it('discard con 409 SESSION_FINISHED es un error http', async () => {
    const { api } = apiWith(() => jsonResponse(errorBody(ERROR_CODES.finished), 409));
    expect((await failureOf(api.discard('s1'))).failure).toMatchObject({ kind: 'http', status: 409, code: 'SESSION_FINISHED' });
  });

  it('los GET no llevan cuerpo ni Content-Type', async () => {
    const { api, fetchMock } = apiWith(() => jsonResponse({ items: [], nextBefore: null }));
    await api.listSessions({});
    const [, init] = fetchMock.mock.calls[0] ?? [];
    expect(init?.body).toBeUndefined();
    expect(init?.headers).toBeUndefined();
  });

  it('listSessions sin filtros no arma query', async () => {
    const { api, fetchMock } = apiWith(() => jsonResponse({ items: [], nextBefore: null }));
    await api.listSessions({});
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/sessions');
  });

  it('listSessions arma la query solo con los campos presentes', async () => {
    const { api, fetchMock } = apiWith(() => jsonResponse({ items: [], nextBefore: null }));
    await api.listSessions({ status: 'finished', before: 1700000000000 });
    await api.listSessions({ limit: 5 });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/sessions?status=finished&before=1700000000000');
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/sessions?limit=5');
  });

  it('listSessions conserva un before igual a 0', async () => {
    const { api, fetchMock } = apiWith(() => jsonResponse({ items: [], nextBefore: null }));
    await api.listSessions({ before: 0 });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/sessions?before=0');
  });

  it('el id va por encodeURIComponent en todas las rutas', async () => {
    const { api, fetchMock } = apiWith(() => jsonResponse(errorBody('X'), 500));
    const id = 'a/b?c#d e';
    const encoded = 'a%2Fb%3Fc%23d%20e';
    await api.getSession(id).catch(() => undefined);
    await api.advance(id, { fromStep: 0, count: 1, timeframe: '15m' }).catch(() => undefined);
    await api.finish(id).catch(() => undefined);
    await api.discard(id).catch(() => undefined);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      `/api/sessions/${encoded}`,
      `/api/sessions/${encoded}/advance`,
      `/api/sessions/${encoded}/finish`,
      `/api/sessions/${encoded}/discard`,
    ]);
  });

  it('baseUrl se antepone a la ruta', async () => {
    const { fetchMock } = apiWith(() => jsonResponse({ items: [], nextBefore: null }));
    const api = createHttpApi({ baseUrl: 'http://localhost:3000', fetch: fetchMock as unknown as typeof fetch });
    await api.listSessions({});
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://localhost:3000/api/sessions');
  });
});
