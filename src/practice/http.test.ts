// Prueba las rutas JSON del panel de práctica (`handle`) y las comprobaciones del borde (`checkBorder`): contrato y códigos de cada
// endpoint, validación del avance, doble avance (409), estados, paginación, el descarte (`discard`, 204 e idempotente, y 409 en una
// descartada), el número de sesión (`seq`) y `repeated`, que toda respuesta pase por su esquema de `contract.ts` (y que un campo de más
// lo rompa), que ninguna respuesta de una sesión abierta filtre fechas reales y que un error interno salga como 500 sin detalle.
// Store en memoria, azar y ids fijos, logger mudo.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiError, sessionDelta, sessionList, sessionView, type SessionView } from './contract.js';
import { checkBorder, handle, type ApiRequest, type ApiResponse, type HandleDeps } from './http.js';
import { openPracticeStore, type PracticeStore } from './store.js';
import { practiceConfig, practiceData, seededRandom } from '../../tests/helpers/practice-data.js';

const NOW0 = 1_800_000_000_000;
const silent = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() } as unknown as Logger;

let store: PracticeStore;
let clock: number;
let ids: number;

function makeDeps(overrides: Partial<HandleDeps> = {}): HandleDeps {
  return {
    data: practiceData(),
    config: practiceConfig(),
    store,
    random: seededRandom(7),
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    now: () => (clock += 1000),
    logger: silent,
    ...overrides,
  };
}

function call(deps: HandleDeps, method: string, path: string, body?: unknown, query: Record<string, string> = {}): ApiResponse {
  const request: ApiRequest = { method, path, query, headers: {}, body };
  return handle(request, deps);
}

function errorOf(response: ApiResponse): { code: string; message: string; [key: string]: unknown } {
  return (response.body as { error: { code: string; message: string } }).error;
}

/** Crea una sesión y devuelve su id. */
function create(deps: HandleDeps): string {
  const response = call(deps, 'POST', '/api/sessions', {});
  expect(response.status).toBe(201);
  return (response.body as { id: string }).id;
}

beforeEach(() => {
  store = openPracticeStore(':memory:');
  clock = NOW0;
  ids = 0;
});

afterEach(() => {
  store.close();
});

describe('POST /api/sessions', () => {
  it('crea una sesión con 201, paso 0, velas con tiempo de sesión e indicatorSettings', () => {
    const response = call(makeDeps(), 'POST', '/api/sessions', {});
    expect(response.status).toBe(201);
    const view = response.body as {
      id: string;
      status: string;
      step: number;
      candles: { '15m': { t: number; indicators: object }[]; '1h': unknown[] };
      reveal: unknown;
      indicatorSettings: unknown;
    };
    expect(view.id).toBe('00000000-0000-4000-8000-000000000001');
    expect(view.status).toBe('open');
    expect(view.step).toBe(0);
    expect(view.candles['15m'].length).toBeGreaterThan(0);
    expect(view.candles['1h'].length).toBeGreaterThan(0);
    expect(view.reveal).toBeNull();
    expect(view.indicatorSettings).toBeDefined();
    // el tiempo de sesión arranca en la época ficticia (año 2000), nunca en 2024
    expect(view.candles['15m'][0]?.t).toBeGreaterThanOrEqual(946_684_800 - 10 * 86_400);
    expect(view.candles['15m'][0]?.t).toBeLessThan(946_684_800 + 400 * 86_400);
  });

  it('acepta cuerpo vacío (undefined) como {}', () => {
    expect(call(makeDeps(), 'POST', '/api/sessions', undefined).status).toBe(201);
  });

  it.each([[{ symbol: 'ETHUSDT' }], [{ a: 1 }], [[]], [null], ['x'], [5]])('rechaza con 400 un cuerpo con campos o de otro tipo: %j', (body) => {
    const response = call(makeDeps(), 'POST', '/api/sessions', body);
    expect(response.status).toBe(400);
    expect(errorOf(response).code).toBe('INVALID_REQUEST');
    expect(store.list({ limit: 10 })).toHaveLength(0);
  });

  it('da 409 OPEN_SESSION_EXISTS con el sessionId de la abierta al crear dos veces, sin guardar otra', () => {
    const deps = makeDeps();
    const id = create(deps);
    const second = call(deps, 'POST', '/api/sessions', {});
    expect(second.status).toBe(409);
    expect(errorOf(second).code).toBe('OPEN_SESSION_EXISTS');
    expect(errorOf(second).sessionId).toBe(id);
    expect(store.list({ limit: 10 })).toHaveLength(1);
  });

  it('da 503 NO_VALID_START si todos los puntos caen en huecos', () => {
    const data = practiceData({ gaps: [{ from: 1_704_067_200_000 + 86_400_000, to: 1_704_067_200_000 + 89 * 86_400_000 }] });
    const response = call(makeDeps({ data }), 'POST', '/api/sessions', {});
    expect(response.status).toBe(503);
    expect(errorOf(response).code).toBe('NO_VALID_START');
    expect(store.list({ limit: 10 })).toHaveLength(0);
  });
});

describe('GET /api/sessions/:id', () => {
  it('devuelve 200 con la misma vista que la creación', () => {
    const deps = makeDeps();
    const created = call(deps, 'POST', '/api/sessions', {});
    const id = (created.body as { id: string }).id;
    const got = call(deps, 'GET', `/api/sessions/${id}`);
    expect(got.status).toBe(200);
    expect(got.body).toEqual(created.body);
  });

  it('da 404 SESSION_NOT_FOUND si no existe', () => {
    const response = call(makeDeps(), 'GET', `/api/sessions/${randomUUID()}`);
    expect(response.status).toBe(404);
    expect(errorOf(response).code).toBe('SESSION_NOT_FOUND');
  });

  it.each(['abc', '123', 'zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz', '%27%20OR%201=1', '00000000-0000-4000-8000-00000000000'])(
    'da 400 si el id no es UUID: %s',
    (id) => {
      const response = call(makeDeps(), 'GET', `/api/sessions/${id}`);
      expect(response.status).toBe(400);
      expect(errorOf(response).code).toBe('INVALID_REQUEST');
    },
  );
});

describe('POST /api/sessions/:id/advance', () => {
  it('avanza 1 vela de 15m: 200, step 1 y una vela nueva con su tiempo de sesión', () => {
    const deps = makeDeps();
    const id = create(deps);
    const response = call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: 0, count: 1, timeframe: '15m' });
    expect(response.status).toBe(200);
    const delta = response.body as { step: number; appended: { '15m': { t: number }[]; '1h': unknown[] }; stop: unknown };
    expect(delta.step).toBe(1);
    expect(delta.appended['15m']).toHaveLength(1);
    expect(delta.stop).toBeNull();
    expect((store.get(id) ?? { step: -1 }).step).toBe(1);
  });

  it('avanza 4 velas de 15m y trae una vela de 1h al cerrar la hora', () => {
    const deps = makeDeps();
    const id = create(deps);
    const response = call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: 0, count: 4, timeframe: '15m' });
    const delta = response.body as { step: number; appended: { '15m': unknown[]; '1h': unknown[] } };
    expect(delta.step).toBe(4);
    expect(delta.appended['15m']).toHaveLength(4);
    expect(delta.appended['1h']).toHaveLength(1);
  });

  it.each([
    ['count 0', { fromStep: 0, count: 0, timeframe: '15m' }],
    ['count negativo', { fromStep: 0, count: -3, timeframe: '15m' }],
    ['count decimal', { fromStep: 0, count: 1.5, timeframe: '15m' }],
    ['count texto', { fromStep: 0, count: '1', timeframe: '15m' }],
    ['count nulo', { fromStep: 0, count: null, timeframe: '15m' }],
    ['count sin definir', { fromStep: 0, timeframe: '15m' }],
    ['count enorme', { fromStep: 0, count: 1e308, timeframe: '15m' }],
    ['timeframe 5m', { fromStep: 0, count: 1, timeframe: '5m' }],
    ['timeframe 1d', { fromStep: 0, count: 1, timeframe: '1d' }],
    ['sin timeframe', { fromStep: 0, count: 1 }],
    ['fromStep negativo', { fromStep: -1, count: 1, timeframe: '15m' }],
    ['fromStep decimal', { fromStep: 0.5, count: 1, timeframe: '15m' }],
    ['sin fromStep', { count: 1, timeframe: '15m' }],
    ['campo de más', { fromStep: 0, count: 1, timeframe: '15m', userId: 'x' }],
    ['cuerpo vacío', undefined],
    ['cuerpo nulo', null],
    ['cuerpo arreglo', []],
  ])('rechaza con 400 y no mueve el cursor: %s', (_name, body) => {
    const deps = makeDeps();
    const id = create(deps);
    const response = call(deps, 'POST', `/api/sessions/${id}/advance`, body);
    expect(response.status).toBe(400);
    expect(errorOf(response).code).toBe('INVALID_REQUEST');
    expect((store.get(id) ?? { step: -1 }).step).toBe(0);
  });

  it('rechaza con 400 un count mayor que el tope de cada temporalidad, y acepta justo el tope', () => {
    const deps = makeDeps();
    const id = create(deps);
    const over15 = call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: 0, count: 673, timeframe: '15m' });
    expect(over15.status).toBe(400);
    expect(errorOf(over15).code).toBe('INVALID_REQUEST');
    const over1h = call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: 0, count: 169, timeframe: '1h' });
    expect(over1h.status).toBe(400);
    expect((store.get(id) ?? { step: -1 }).step).toBe(0);
    const exact = call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: 0, count: 168, timeframe: '1h' });
    expect(exact.status).toBe(200);
  });

  it('da 400 si el id no es UUID y 404 si no existe', () => {
    const deps = makeDeps();
    const body = { fromStep: 0, count: 1, timeframe: '15m' };
    expect(call(deps, 'POST', '/api/sessions/no-es-uuid/advance', body).status).toBe(400);
    const missing = call(deps, 'POST', `/api/sessions/${randomUUID()}/advance`, body);
    expect(missing.status).toBe(404);
    expect(errorOf(missing).code).toBe('SESSION_NOT_FOUND');
  });

  it('doble avance con el mismo fromStep: el segundo da 409 SESSION_STEP_MISMATCH y el cursor avanza una sola vez', () => {
    const deps = makeDeps();
    const id = create(deps);
    const body = { fromStep: 0, count: 3, timeframe: '15m' };
    const first = call(deps, 'POST', `/api/sessions/${id}/advance`, body);
    const second = call(deps, 'POST', `/api/sessions/${id}/advance`, body);
    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(errorOf(second).code).toBe('SESSION_STEP_MISMATCH');
    expect((store.get(id) ?? { step: -1 }).step).toBe(3);
    const view = call(deps, 'GET', `/api/sessions/${id}`).body as { step: number };
    expect(view.step).toBe(3);
  });

  describe('dos procesos sobre el mismo archivo (no se reabre una sesión cerrada)', () => {
    let dir: string;
    let storeA: PracticeStore;
    let storeB: PracticeStore;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'practice-http-'));
      storeA = openPracticeStore(join(dir, 'practice.db'));
      storeB = openPracticeStore(join(dir, 'practice.db'));
    });
    afterEach(() => {
      storeA.close();
      storeB.close();
      rmSync(dir, { recursive: true, force: true });
    });

    it('avanzar una sesión que otro proceso ya terminó da 409 y no la reabre', () => {
      const depsA = makeDeps({ store: storeA });
      const depsB = makeDeps({ store: storeB });
      const id = create(depsA);
      expect(call(depsA, 'POST', `/api/sessions/${id}/finish`, {}).status).toBe(200);
      const finishedAt = storeA.get(id)?.finishedAt;
      expect(finishedAt).not.toBeNull();
      const response = call(depsB, 'POST', `/api/sessions/${id}/advance`, { fromStep: 0, count: 1, timeframe: '15m' });
      expect(response.status).toBe(409);
      expect(storeB.get(id)).toMatchObject({ status: 'finished', finishedAt });
      expect(storeA.getOpen()).toBeNull();
    });

    it('carrera: B ya leyó la sesión abierta, A la termina y el avance de B da 409 SESSION_STEP_MISMATCH sin reabrirla', () => {
      const depsA = makeDeps({ store: storeA });
      const id = create(depsA);
      // B lo ve todo igual que el store real, pero su `get` devuelve la sesión como estaba antes de que A la terminara.
      const stale = storeB.get(id);
      expect(stale?.status).toBe('open');
      const staleStore: PracticeStore = { ...storeB, get: () => stale ?? null };
      const depsB = makeDeps({ store: staleStore });
      expect(call(depsA, 'POST', `/api/sessions/${id}/finish`, {}).status).toBe(200);
      const finishedAt = storeA.get(id)?.finishedAt;
      const response = call(depsB, 'POST', `/api/sessions/${id}/advance`, { fromStep: 0, count: 1, timeframe: '15m' });
      expect(response.status).toBe(409);
      expect(errorOf(response).code).toBe('SESSION_STEP_MISMATCH');
      expect(storeA.get(id)).toMatchObject({ status: 'finished', finishedAt });
      expect(storeA.getOpen()).toBeNull();
    });

    it('carrera: finish con una lectura vieja sobre una descartada da 409 y la descartada sigue descartada', () => {
      const depsA = makeDeps({ store: storeA });
      const id = create(depsA);
      const stale = storeB.get(id);
      const depsB = makeDeps({ store: { ...storeB, get: () => stale ?? null } });
      expect(call(depsA, 'POST', `/api/sessions/${id}/discard`, {}).status).toBe(204);
      const response = call(depsB, 'POST', `/api/sessions/${id}/finish`, {});
      expect(response.status).toBe(409);
      expect(errorOf(response).code).toBe('SESSION_STEP_MISMATCH');
      expect(storeA.get(id)?.status).toBe('discarded');
    });
  });

  it('da 409 SESSION_STEP_MISMATCH si fromStep es mayor que el actual', () => {
    const deps = makeDeps();
    const id = create(deps);
    const response = call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: 5, count: 1, timeframe: '15m' });
    expect(response.status).toBe(409);
    expect(errorOf(response).code).toBe('SESSION_STEP_MISMATCH');
  });

  it('da 409 SESSION_FINISHED al avanzar una sesión terminada', () => {
    const deps = makeDeps();
    const id = create(deps);
    call(deps, 'POST', `/api/sessions/${id}/finish`, {});
    const response = call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: 0, count: 1, timeframe: '15m' });
    expect(response.status).toBe(409);
    expect(errorOf(response).code).toBe('SESSION_FINISHED');
  });

  it('al final de los datos recorta y avisa con stop end_of_data', () => {
    const deps = makeDeps();
    const id = create(deps);
    let step = 0;
    let stop: unknown = null;
    for (let i = 0; i < 20 && stop === null; i++) {
      const response = call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: step, count: 672, timeframe: '15m' });
      expect(response.status).toBe(200);
      const delta = response.body as { step: number; stop: unknown };
      step = delta.step;
      stop = delta.stop;
    }
    expect(stop).toEqual({ reason: 'end_of_data' });
    const again = call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: step, count: 1, timeframe: '15m' });
    expect(again.status).toBe(200);
    expect((again.body as { appended: { '15m': unknown[] } }).appended['15m']).toHaveLength(0);
    expect((again.body as { stop: unknown }).stop).toEqual({ reason: 'end_of_data' });
  });
});

describe('POST /api/sessions/:id/finish', () => {
  it('termina la sesión y revela las fechas reales en ISO', () => {
    const deps = makeDeps();
    const id = create(deps);
    const response = call(deps, 'POST', `/api/sessions/${id}/finish`, {});
    expect(response.status).toBe(200);
    const view = response.body as { status: string; reveal: { startedAt: string; endedAt: string; firstVisibleAt: string } };
    expect(view.status).toBe('finished');
    expect(view.reveal.startedAt).toMatch(/^2024-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    expect(view.reveal.firstVisibleAt <= view.reveal.startedAt).toBe(true);
    expect(view.reveal.startedAt <= view.reveal.endedAt).toBe(true);
  });

  it('es idempotente: terminar dos veces da 200 y lo mismo, sin cambiar finishedAt', () => {
    const deps = makeDeps();
    const id = create(deps);
    const first = call(deps, 'POST', `/api/sessions/${id}/finish`, {});
    const finishedAt = (store.get(id) ?? { finishedAt: null }).finishedAt;
    const second = call(deps, 'POST', `/api/sessions/${id}/finish`, {});
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect((store.get(id) ?? { finishedAt: null }).finishedAt).toBe(finishedAt);
    expect(finishedAt).not.toBeNull();
  });

  it('acepta cuerpo vacío y rechaza campos de más con 400', () => {
    const deps = makeDeps();
    const id = create(deps);
    expect(call(deps, 'POST', `/api/sessions/${id}/finish`, { x: 1 }).status).toBe(400);
    expect(call(deps, 'POST', `/api/sessions/${id}/finish`, undefined).status).toBe(200);
  });

  it('da 404 si no existe y 400 si el id no es UUID', () => {
    const deps = makeDeps();
    expect(call(deps, 'POST', `/api/sessions/${randomUUID()}/finish`, {}).status).toBe(404);
    expect(call(deps, 'POST', '/api/sessions/xx/finish', {}).status).toBe(400);
  });

  it('permite crear otra sesión después de terminar', () => {
    const deps = makeDeps();
    const id = create(deps);
    call(deps, 'POST', `/api/sessions/${id}/finish`, {});
    expect(call(deps, 'POST', '/api/sessions', {}).status).toBe(201);
  });
});

describe('rutas y métodos', () => {
  it('da 404 NOT_FOUND en una ruta desconocida y 405 en un método no permitido', () => {
    const deps = makeDeps();
    const id = create(deps);
    expect(errorOf(call(deps, 'GET', '/api/nada'))).toMatchObject({ code: 'NOT_FOUND' });
    expect(call(deps, 'GET', '/api/nada').status).toBe(404);
    for (const [method, path] of [
      ['DELETE', '/api/sessions'],
      ['PUT', `/api/sessions/${id}`],
      ['GET', `/api/sessions/${id}/advance`],
      ['GET', `/api/sessions/${id}/finish`],
      ['POST', `/api/sessions/${id}`],
    ] as const) {
      const response = call(deps, method, path, {});
      expect(response.status, `${method} ${path}`).toBe(405);
      expect(errorOf(response).code).toBe('METHOD_NOT_ALLOWED');
    }
  });

  it('da el formato de error único { error: { code, message } } con message en texto', () => {
    const response = call(makeDeps(), 'GET', `/api/sessions/${randomUUID()}`);
    expect(Object.keys(response.body as object)).toEqual(['error']);
    expect(typeof errorOf(response).message).toBe('string');
    expect(errorOf(response).message.length).toBeGreaterThan(0);
  });
});

describe('GET /api/sessions (lista)', () => {
  /** Crea `n` sesiones terminadas con createdAt creciente; devuelve los ids de la más vieja a la más nueva. */
  function seedFinished(deps: HandleDeps, n: number): string[] {
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = create(deps);
      call(deps, 'POST', `/api/sessions/${id}/finish`, {});
      out.push(id);
    }
    return out;
  }

  it('lista vacía: items [] y nextBefore null', () => {
    const response = call(makeDeps(), 'GET', '/api/sessions');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ items: [], nextBefore: null });
  });

  it('devuelve de la más nueva a la más vieja con la forma { id, seq, status, repeated, step, createdAt, finishedAt }', () => {
    const deps = makeDeps();
    const ids = seedFinished(deps, 3);
    const body = call(deps, 'GET', '/api/sessions').body as { items: Record<string, unknown>[]; nextBefore: number | null };
    expect(body.items.map((item) => item.id)).toEqual([...ids].reverse());
    expect(Object.keys(body.items[0] ?? {}).sort()).toEqual(['createdAt', 'finishedAt', 'id', 'repeated', 'seq', 'status', 'step']);
    expect(body.items.map((item) => item.seq)).toEqual([3, 2, 1]);
    expect(body.items.map((item) => item.status)).toEqual(['finished', 'finished', 'finished']);
    expect(body.nextBefore).toBeNull();
  });

  it('pagina con limit y before, y nextBefore es null en la última página', () => {
    const deps = makeDeps();
    const ids = seedFinished(deps, 5);
    const newestFirst = [...ids].reverse();
    const page1 = call(deps, 'GET', '/api/sessions', undefined, { limit: '2' }).body as {
      items: { id: string }[];
      nextBefore: number | null;
    };
    expect(page1.items.map((i) => i.id)).toEqual(newestFirst.slice(0, 2));
    expect(page1.nextBefore).not.toBeNull();
    const page2 = call(deps, 'GET', '/api/sessions', undefined, { limit: '2', before: String(page1.nextBefore) }).body as {
      items: { id: string }[];
      nextBefore: number | null;
    };
    expect(page2.items.map((i) => i.id)).toEqual(newestFirst.slice(2, 4));
    expect(page2.nextBefore).not.toBeNull();
    const page3 = call(deps, 'GET', '/api/sessions', undefined, { limit: '2', before: String(page2.nextBefore) }).body as {
      items: { id: string }[];
      nextBefore: number | null;
    };
    expect(page3.items.map((i) => i.id)).toEqual(newestFirst.slice(4));
    expect(page3.nextBefore).toBeNull();
  });

  it('una página justo del tamaño de limit no da nextBefore', () => {
    const deps = makeDeps();
    seedFinished(deps, 2);
    const body = call(deps, 'GET', '/api/sessions', undefined, { limit: '2' }).body as { items: unknown[]; nextBefore: number | null };
    expect(body.items).toHaveLength(2);
    expect(body.nextBefore).toBeNull();
  });

  it('filtra por status', () => {
    const deps = makeDeps();
    const finished = seedFinished(deps, 2);
    const open = create(deps);
    const openList = call(deps, 'GET', '/api/sessions', undefined, { status: 'open' }).body as { items: { id: string }[] };
    expect(openList.items.map((i) => i.id)).toEqual([open]);
    const doneList = call(deps, 'GET', '/api/sessions', undefined, { status: 'finished' }).body as { items: { id: string }[] };
    expect(doneList.items.map((i) => i.id)).toEqual([...finished].reverse());
    expect((call(deps, 'GET', '/api/sessions', undefined, { status: 'discarded' }).body as { items: unknown[] }).items).toEqual([]);
  });

  it('filtra por status discarded y la descartada conserva su seq y su finishedAt', () => {
    const deps = makeDeps();
    const first = create(deps);
    call(deps, 'POST', `/api/sessions/${first}/discard`, {});
    const second = create(deps);
    call(deps, 'POST', `/api/sessions/${second}/finish`, {});
    const list = call(deps, 'GET', '/api/sessions', undefined, { status: 'discarded' }).body as { items: Record<string, unknown>[] };
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ id: first, seq: 1, status: 'discarded', repeated: false, step: 0 });
    expect(typeof list.items[0]?.finishedAt).toBe('number');
  });

  it('usa 20 por defecto y acepta los bordes 1 y 50', () => {
    const deps = makeDeps();
    seedFinished(deps, 3);
    expect(call(deps, 'GET', '/api/sessions', undefined, { limit: '1' }).status).toBe(200);
    expect(call(deps, 'GET', '/api/sessions', undefined, { limit: '50' }).status).toBe(200);
    expect((call(deps, 'GET', '/api/sessions').body as { items: unknown[] }).items).toHaveLength(3);
  });

  it.each([
    [{ limit: '0' }],
    [{ limit: '51' }],
    [{ limit: '-1' }],
    [{ limit: '1.5' }],
    [{ limit: 'abc' }],
    [{ before: 'ayer' }],
    [{ before: '-5' }],
    [{ status: 'cerrada' }],
    [{ otro: '1' }],
  ])('da 400 si el query es inválido: %j', (query) => {
    const response = call(makeDeps(), 'GET', '/api/sessions', undefined, query);
    expect(response.status).toBe(400);
    expect(errorOf(response).code).toBe('INVALID_REQUEST');
  });
});

describe('fugas de fechas reales en una sesión abierta', () => {
  const FORBIDDEN_KEYS = new Set(['openTime', 'closeTime', 'startTime', 'cursorTime', 'anchorTime']);
  const ISO_LIKE = /\d{4}-\d{2}-\d{2}/;

  /** Recorre el JSON y devuelve lo que huele a fecha real. `skipKeys` son las claves de la lista que sí pueden ser horas de la máquina. */
  function leaks(value: unknown, path: string, skipKeys: ReadonlySet<string>): string[] {
    if (typeof value === 'number') return value >= 1e12 && value < 1e13 ? [`${path}=${value} (número con forma de ms)`] : [];
    if (typeof value === 'string') return ISO_LIKE.test(value) ? [`${path}="${value}" (texto con forma de fecha)`] : [];
    if (Array.isArray(value)) return value.flatMap((item, i) => leaks(item, `${path}[${i}]`, skipKeys));
    if (typeof value === 'object' && value !== null) {
      return Object.entries(value).flatMap(([key, child]) => {
        if (FORBIDDEN_KEYS.has(key)) return [`${path}.${key} (clave prohibida)`];
        if (skipKeys.has(key)) return [];
        return leaks(child, `${path}.${key}`, skipKeys);
      });
    }
    return [];
  }

  it('crear, leer, avanzar y listar no llevan números tipo ms, fechas en texto ni claves de tiempo de mercado', () => {
    const deps = makeDeps({ now: () => 1_800_000_000_000 });
    const none = new Set<string>();
    const created = call(deps, 'POST', '/api/sessions', {});
    expect(created.status).toBe(201);
    const id = (created.body as { id: string }).id;
    expect(leaks(created.body, 'create', none)).toEqual([]);
    expect(leaks(call(deps, 'GET', `/api/sessions/${id}`).body, 'get', none)).toEqual([]);
    let step = 0;
    for (const [count, timeframe] of [
      [1, '15m'],
      [7, '15m'],
      [3, '1h'],
      [96, '15m'],
    ] as const) {
      const response = call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: step, count, timeframe });
      expect(response.status).toBe(200);
      step = (response.body as { step: number }).step;
      expect(leaks(response.body, `advance ${count}${timeframe}`, none)).toEqual([]);
    }
    expect(leaks(call(deps, 'GET', `/api/sessions/${id}`).body, 'get2', none)).toEqual([]);
    const list = call(deps, 'GET', '/api/sessions', undefined, { status: 'open' });
    expect(leaks(list.body, 'list', new Set(['createdAt', 'finishedAt']))).toEqual([]);
  });

  it('el detector encuentra una fuga plantada (el test de fugas no es vacío)', () => {
    const planted = { candles: [{ t: 946_684_800, extra: 1_704_067_200_000 }], note: '2024-01-01T00:00:00Z', openTime: 5 };
    expect(leaks(planted, 'x', new Set())).toHaveLength(3);
  });

  it('después de finish, reveal sí lleva fechas ISO', () => {
    const deps = makeDeps();
    const id = create(deps);
    const finished = call(deps, 'POST', `/api/sessions/${id}/finish`, {});
    expect(leaks(finished.body, 'finish', new Set())).not.toEqual([]);
  });
});

describe('errores internos', () => {
  it('si el store lanza, responde 500 INTERNAL_ERROR sin stack ni mensaje interno y registra el error', () => {
    const boom = new Error('SQLITE_CORRUPT: disk image is malformed at /secret/path.db');
    const error = vi.fn();
    const logger = { error, info: vi.fn(), warn: vi.fn(), debug: vi.fn() } as unknown as Logger;
    const broken: PracticeStore = {
      ...store,
      get: () => {
        throw boom;
      },
    };
    const deps = makeDeps({ store: broken, logger });
    const response = call(deps, 'GET', `/api/sessions/${randomUUID()}`);
    expect(response.status).toBe(500);
    expect(errorOf(response).code).toBe('INTERNAL_ERROR');
    const text = JSON.stringify(response.body);
    expect(text).not.toContain('SQLITE');
    expect(text).not.toContain('/secret');
    expect(text).not.toContain('at ');
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[0]).toMatchObject({ err: boom });
  });

  it('si el store lanza al avanzar, tampoco filtra detalles', () => {
    const deps = makeDeps();
    const id = create(deps);
    const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() } as unknown as Logger;
    const broken: PracticeStore = {
      ...store,
      update: () => {
        throw new Error('database is locked');
      },
    };
    const response = call({ ...deps, store: broken, logger }, 'POST', `/api/sessions/${id}/advance`, {
      fromStep: 0,
      count: 1,
      timeframe: '15m',
    });
    expect(response.status).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain('locked');
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('checkBorder', () => {
  const port = 4646;
  const json = { 'content-type': 'application/json' };

  it.each(['127.0.0.1:4646', 'localhost:4646'])('deja pasar el Host propio %s', (host) => {
    expect(checkBorder({ method: 'GET', headers: { host } }, port)).toBeNull();
    expect(checkBorder({ method: 'POST', headers: { host, ...json } }, port)).toBeNull();
  });

  it.each([
    [undefined],
    ['evil.example'],
    ['evil.example:4646'],
    ['127.0.0.1'],
    ['127.0.0.1:4647'],
    ['localhost'],
    ['127.0.0.1:4646.evil.example'],
    ['[::1]:4646'],
    ['0.0.0.0:4646'],
    ['LOCALHOST:4646'],
  ])('da 421 MISDIRECTED_REQUEST con Host %s', (host) => {
    const response = checkBorder({ method: 'GET', headers: { host } }, port);
    expect(response?.status).toBe(421);
    expect(errorOf(response as ApiResponse).code).toBe('MISDIRECTED_REQUEST');
  });

  it('en un POST, un Origin ajeno da 403 FORBIDDEN_ORIGIN', () => {
    for (const origin of ['https://evil.example', 'http://127.0.0.1:9999', 'http://127.0.0.1:4646.evil.example', 'null', 'https://127.0.0.1:4646']) {
      const response = checkBorder({ method: 'POST', headers: { host: '127.0.0.1:4646', origin, ...json } }, port);
      expect(response?.status, origin).toBe(403);
      expect(errorOf(response as ApiResponse).code).toBe('FORBIDDEN_ORIGIN');
    }
  });

  it('en un POST, el Origin propio o ausente pasa', () => {
    for (const origin of ['http://127.0.0.1:4646', 'http://localhost:4646', undefined]) {
      expect(checkBorder({ method: 'POST', headers: { host: '127.0.0.1:4646', origin, ...json } }, port), String(origin)).toBeNull();
    }
  });

  it('un GET con Origin ajeno no se bloquea por Origin (solo los POST)', () => {
    expect(checkBorder({ method: 'GET', headers: { host: '127.0.0.1:4646', origin: 'https://evil.example' } }, port)).toBeNull();
  });

  it('en un POST exige application/json: acepta parámetros y mayúsculas, rechaza el resto con 415', () => {
    const base = { host: '127.0.0.1:4646' };
    for (const type of ['application/json', 'application/json; charset=utf-8', 'Application/JSON']) {
      expect(checkBorder({ method: 'POST', headers: { ...base, 'content-type': type } }, port), type).toBeNull();
    }
    for (const type of [undefined, '', 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', 'application/jsonx', 'text/json']) {
      const response = checkBorder({ method: 'POST', headers: { ...base, 'content-type': type } }, port);
      expect(response?.status, String(type)).toBe(415);
      expect(errorOf(response as ApiResponse).code).toBe('UNSUPPORTED_MEDIA_TYPE');
    }
  });

  it('el Host se comprueba antes que el Origin y el Content-Type', () => {
    const response = checkBorder({ method: 'POST', headers: { host: 'evil.example', origin: 'https://evil.example' } }, port);
    expect(response?.status).toBe(421);
  });
});

describe('POST /api/sessions/:id/discard', () => {
  it('descarta una abierta: 204 sin cuerpo y la vista queda en discarded, sin reveal ni fechas', () => {
    const deps = makeDeps();
    const id = create(deps);
    call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: 0, count: 3, timeframe: '15m' });
    const response = call(deps, 'POST', `/api/sessions/${id}/discard`, {});
    expect(response.status).toBe(204);
    expect(response.body).toBeUndefined();
    const got = call(deps, 'GET', `/api/sessions/${id}`);
    expect(got.status).toBe(200);
    const view = got.body as SessionView;
    expect(view.status).toBe('discarded');
    expect(view.reveal).toBeNull();
    expect(view.step).toBe(3);
    expect(JSON.stringify(view)).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(store.get(id)?.finishedAt).not.toBeNull();
  });

  it('acepta el cuerpo vacío y rechaza con 400 campos de más o un cuerpo de otro tipo, sin descartar', () => {
    const deps = makeDeps();
    const id = create(deps);
    for (const body of [{ x: 1 }, [], null, 'x', 5]) {
      const response = call(deps, 'POST', `/api/sessions/${id}/discard`, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(errorOf(response).code).toBe('INVALID_REQUEST');
    }
    expect(store.get(id)?.status).toBe('open');
    expect(call(deps, 'POST', `/api/sessions/${id}/discard`, undefined).status).toBe(204);
  });

  it('es idempotente: descartar otra vez da 204 y no cambia finishedAt', () => {
    const deps = makeDeps();
    const id = create(deps);
    expect(call(deps, 'POST', `/api/sessions/${id}/discard`, {}).status).toBe(204);
    const finishedAt = store.get(id)?.finishedAt;
    expect(finishedAt).not.toBeNull();
    const again = call(deps, 'POST', `/api/sessions/${id}/discard`, {});
    expect(again.status).toBe(204);
    expect(again.body).toBeUndefined();
    expect(store.get(id)?.finishedAt).toBe(finishedAt);
    expect(store.get(id)?.status).toBe('discarded');
  });

  it('da 404 SESSION_NOT_FOUND si no existe y 400 si el id no es UUID', () => {
    const deps = makeDeps();
    const missing = call(deps, 'POST', `/api/sessions/${randomUUID()}/discard`, {});
    expect(missing.status).toBe(404);
    expect(errorOf(missing).code).toBe('SESSION_NOT_FOUND');
    expect(call(deps, 'POST', '/api/sessions/no-es-uuid/discard', {}).status).toBe(400);
  });

  it('da 409 SESSION_FINISHED sobre una terminada y la deja terminada, con su reveal', () => {
    const deps = makeDeps();
    const id = create(deps);
    call(deps, 'POST', `/api/sessions/${id}/finish`, {});
    const response = call(deps, 'POST', `/api/sessions/${id}/discard`, {});
    expect(response.status).toBe(409);
    expect(errorOf(response).code).toBe('SESSION_FINISHED');
    expect(store.get(id)?.status).toBe('finished');
    expect((call(deps, 'GET', `/api/sessions/${id}`).body as SessionView).reveal).not.toBeNull();
  });

  it('da 409 SESSION_STEP_MISMATCH si la sesión cambió mientras se descartaba, y no la descarta', () => {
    const deps = makeDeps();
    const id = create(deps);
    const stale: PracticeStore = { ...store, update: () => false };
    const response = call({ ...deps, store: stale }, 'POST', `/api/sessions/${id}/discard`, {});
    expect(response.status).toBe(409);
    expect(errorOf(response).code).toBe('SESSION_STEP_MISMATCH');
    expect(store.get(id)?.status).toBe('open');
  });

  it('después de descartar se puede crear otra (201), con el seq siguiente', () => {
    const deps = makeDeps();
    const first = create(deps);
    call(deps, 'POST', `/api/sessions/${first}/discard`, {});
    const second = call(deps, 'POST', '/api/sessions', {});
    expect(second.status).toBe(201);
    expect((second.body as SessionView).seq).toBe(2);
    expect((second.body as SessionView).id).not.toBe(first);
  });

  it('con una sesión abierta sin descartar, crear da 409 OPEN_SESSION_EXISTS con el sessionId de la abierta, también tras descartar otra antes', () => {
    const deps = makeDeps();
    const first = create(deps);
    call(deps, 'POST', `/api/sessions/${first}/discard`, {});
    const open = create(deps);
    const blocked = call(deps, 'POST', '/api/sessions', {});
    expect(blocked.status).toBe(409);
    expect(errorOf(blocked).code).toBe('OPEN_SESSION_EXISTS');
    expect(errorOf(blocked).sessionId).toBe(open);
    expect(call(deps, 'POST', `/api/sessions/${open}/discard`, {}).status).toBe(204);
    expect(call(deps, 'POST', '/api/sessions', {}).status).toBe(201);
  });

  it('descartar no crea una sesión abierta ni da OPEN_SESSION_EXISTS', () => {
    const deps = makeDeps();
    const id = create(deps);
    const response = call(deps, 'POST', `/api/sessions/${id}/discard`, {});
    expect(response.status).toBe(204);
    expect(store.getOpen()).toBeNull();
  });

  it('GET sobre una ruta discard con otro método da 405', () => {
    const deps = makeDeps();
    const id = create(deps);
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const response = call(deps, method, `/api/sessions/${id}/discard`, {});
      expect(response.status, method).toBe(405);
      expect(errorOf(response).code).toBe('METHOD_NOT_ALLOWED');
    }
    expect(store.get(id)?.status).toBe('open');
  });

  describe('sobre una descartada', () => {
    it('advance da 409 SESSION_DISCARDED y no mueve el cursor', () => {
      const deps = makeDeps();
      const id = create(deps);
      call(deps, 'POST', `/api/sessions/${id}/discard`, {});
      const response = call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: 0, count: 1, timeframe: '15m' });
      expect(response.status).toBe(409);
      expect(errorOf(response).code).toBe('SESSION_DISCARDED');
      expect(store.get(id)?.step).toBe(0);
    });

    it('advance con un pedido inválido sigue dando 400 (se valida antes de mirar el estado)', () => {
      const deps = makeDeps();
      const id = create(deps);
      call(deps, 'POST', `/api/sessions/${id}/discard`, {});
      expect(call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: 0, count: 0, timeframe: '15m' }).status).toBe(400);
    });

    it('finish da 409 SESSION_DISCARDED, no la termina y no revela nada', () => {
      const deps = makeDeps();
      const id = create(deps);
      call(deps, 'POST', `/api/sessions/${id}/discard`, {});
      const response = call(deps, 'POST', `/api/sessions/${id}/finish`, {});
      expect(response.status).toBe(409);
      expect(errorOf(response).code).toBe('SESSION_DISCARDED');
      expect(JSON.stringify(response.body)).not.toMatch(/\d{4}-\d{2}-\d{2}/);
      expect(store.get(id)?.status).toBe('discarded');
    });

    it('GET devuelve la vista con status discarded y reveal null', () => {
      const deps = makeDeps();
      const id = create(deps);
      call(deps, 'POST', `/api/sessions/${id}/discard`, {});
      const view = call(deps, 'GET', `/api/sessions/${id}`).body as SessionView;
      expect(view.status).toBe('discarded');
      expect(view.reveal).toBeNull();
      expect(view.candles['15m'].length).toBeGreaterThan(0);
    });
  });
});

describe('seq y repeated', () => {
  it('tres sesiones creadas, descartando entre medio, llevan seq 1, 2, 3 en la vista y en la lista; una descartada conserva el suyo', () => {
    const deps = makeDeps();
    const first = call(deps, 'POST', '/api/sessions', {}).body as SessionView;
    call(deps, 'POST', `/api/sessions/${first.id}/discard`, {});
    const second = call(deps, 'POST', '/api/sessions', {}).body as SessionView;
    call(deps, 'POST', `/api/sessions/${second.id}/discard`, {});
    const third = call(deps, 'POST', '/api/sessions', {}).body as SessionView;
    expect([first.seq, second.seq, third.seq]).toEqual([1, 2, 3]);
    expect((call(deps, 'GET', `/api/sessions/${first.id}`).body as SessionView).seq).toBe(1);
    expect((call(deps, 'GET', `/api/sessions/${third.id}`).body as SessionView).seq).toBe(3);
    const list = call(deps, 'GET', '/api/sessions').body as { items: { id: string; seq: number; status: string }[] };
    expect(list.items.map((item) => [item.id, item.seq, item.status])).toEqual([
      [third.id, 3, 'open'],
      [second.id, 2, 'discarded'],
      [first.id, 1, 'discarded'],
    ]);
  });

  it('el seq de una sesión no cambia al avanzar ni al terminar', () => {
    const deps = makeDeps();
    const id = create(deps);
    call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: 0, count: 2, timeframe: '15m' });
    expect((call(deps, 'GET', `/api/sessions/${id}`).body as SessionView).seq).toBe(1);
    expect((call(deps, 'POST', `/api/sessions/${id}/finish`, {}).body as SessionView).seq).toBe(1);
  });

  it('una sesión sin tramo previo sale con repeated false', () => {
    const view = call(makeDeps(), 'POST', '/api/sessions', {}).body as SessionView;
    expect(view.repeated).toBe(false);
  });

  describe('con un solo inicio posible, la segunda sesión sale repetida', () => {
    const narrow = (): HandleDeps => makeDeps({ config: practiceConfig({ rangeFrom: '2024-02-20', rangeTo: '2024-02-20' }) });

    it('repeated true en la creación, en la vista y en la lista; la primera sigue en false', () => {
      const deps = narrow();
      const first = call(deps, 'POST', '/api/sessions', {});
      expect((first.body as SessionView).repeated).toBe(false);
      call(deps, 'POST', `/api/sessions/${(first.body as SessionView).id}/discard`, {});
      const second = call(deps, 'POST', '/api/sessions', {});
      expect(second.status).toBe(201);
      const created = second.body as SessionView;
      expect(created.repeated).toBe(true);
      expect((call(deps, 'GET', `/api/sessions/${created.id}`).body as SessionView).repeated).toBe(true);
      const list = call(deps, 'GET', '/api/sessions').body as { items: { id: string; repeated: boolean }[] };
      expect(list.items.map((item) => [item.id, item.repeated])).toEqual([
        [created.id, true],
        [(first.body as SessionView).id, false],
      ]);
    });

    it('una repetida sigue siendo una sesión normal: avanza, se termina y se revela', () => {
      const deps = narrow();
      const first = create(deps);
      call(deps, 'POST', `/api/sessions/${first}/finish`, {});
      const second = call(deps, 'POST', '/api/sessions', {}).body as SessionView;
      expect(second.repeated).toBe(true);
      const advanced = call(deps, 'POST', `/api/sessions/${second.id}/advance`, { fromStep: 0, count: 2, timeframe: '15m' });
      expect(advanced.status).toBe(200);
      const finished = call(deps, 'POST', `/api/sessions/${second.id}/finish`, {}).body as SessionView;
      expect(finished.repeated).toBe(true);
      expect(finished.reveal?.startedAt).toBe('2024-02-20T00:00:00.000Z'); // el único inicio posible
    });
  });

  it('una sesión descartada cuenta como vista: la siguiente evita su tramo o sale marcada como repetida', () => {
    const deps = makeDeps();
    const span = (id: string): { start: number; cursor: number } => {
      const stored = store.get(id);
      return { start: stored?.startTime ?? -1, cursor: stored?.cursorTime ?? -1 };
    };
    const DAY = 86_400_000;
    const seen: { start: number; cursor: number }[] = [];
    let repeated = 0;
    let fresh = 0;
    for (let n = 0; n < 6; n++) {
      const view = call(deps, 'POST', '/api/sessions', {}).body as SessionView;
      const { start } = span(view.id);
      const crosses = seen.some((prev) => start - 3 * DAY <= prev.cursor && start + 10 * DAY >= prev.start - 3 * DAY);
      expect(view.repeated, `sesión ${n + 1}`).toBe(crosses);
      if (view.repeated) repeated++;
      else fresh++;
      expect(call(deps, 'POST', `/api/sessions/${view.id}/discard`, {}).status).toBe(204);
      seen.push(span(view.id));
    }
    expect(fresh).toBeGreaterThan(0);
    expect(repeated).toBeGreaterThan(0);
  });
});

describe('contrato: cada respuesta pasa por su esquema de contract.ts', () => {
  /** Que `body` cumpla `schema`; si no, el mensaje trae lo que falló. */
  function expectValid(schema: { safeParse: (value: unknown) => { success: boolean; error?: { issues: unknown } } }, body: unknown, label: string): void {
    const result = schema.safeParse(body);
    expect(result.success, `${label}: ${JSON.stringify(result.error?.issues)}`).toBe(true);
  }

  function expectInvalid(schema: { safeParse: (value: unknown) => { success: boolean } }, body: unknown, label: string): void {
    expect(schema.safeParse(body).success, label).toBe(false);
  }

  /** Una sesión abierta con velas, un avance, una terminada y una descartada, y la lista con las tres. */
  function scenario(): { created: ApiResponse; got: ApiResponse; advanced: ApiResponse; finished: ApiResponse; discardedView: ApiResponse; list: ApiResponse } {
    const deps = makeDeps();
    const created = call(deps, 'POST', '/api/sessions', {});
    const id = (created.body as SessionView).id;
    const got = call(deps, 'GET', `/api/sessions/${id}`);
    const advanced = call(deps, 'POST', `/api/sessions/${id}/advance`, { fromStep: 0, count: 8, timeframe: '15m' });
    const finished = call(deps, 'POST', `/api/sessions/${id}/finish`, {});
    const other = create(deps);
    call(deps, 'POST', `/api/sessions/${other}/discard`, {});
    const discardedView = call(deps, 'GET', `/api/sessions/${other}`);
    const list = call(deps, 'GET', '/api/sessions');
    return { created, got, advanced, finished, discardedView, list };
  }

  it('crear (201), leer, terminar y leer una descartada cumplen sessionView; avanzar cumple sessionDelta; la lista cumple sessionList', () => {
    const r = scenario();
    expect([r.created.status, r.got.status, r.advanced.status, r.finished.status, r.discardedView.status, r.list.status]).toEqual([201, 200, 200, 200, 200, 200]);
    expectValid(sessionView, r.created.body, 'create');
    expectValid(sessionView, r.got.body, 'get');
    expectValid(sessionView, r.finished.body, 'finish');
    expectValid(sessionView, r.discardedView.body, 'get descartada');
    expectValid(sessionDelta, r.advanced.body, 'advance');
    expectValid(sessionList, r.list.body, 'list');
    expect((r.finished.body as SessionView).reveal).not.toBeNull();
  });

  it('la respuesta del descarte es 204 sin cuerpo (no hay nada que validar)', () => {
    const deps = makeDeps();
    const id = create(deps);
    const response = call(deps, 'POST', `/api/sessions/${id}/discard`, {});
    expect(response).toEqual({ status: 204, body: undefined });
  });

  it('cada error de cada endpoint cumple apiError', () => {
    const deps = makeDeps();
    const body = { fromStep: 0, count: 1, timeframe: '15m' };
    const finished = create(deps);
    call(deps, 'POST', `/api/sessions/${finished}/finish`, {});
    const discarded = create(deps);
    call(deps, 'POST', `/api/sessions/${discarded}/discard`, {});
    const open = create(deps);
    const broken: PracticeStore = {
      ...store,
      get: () => {
        throw new Error('boom');
      },
    };
    const emptyStore = openPracticeStore(':memory:');
    const gapped = makeDeps({
      store: emptyStore,
      data: practiceData({ gaps: [{ from: 1_704_067_200_000 + 86_400_000, to: 1_704_067_200_000 + 89 * 86_400_000 }] }),
    });
    const noStart = call(gapped, 'POST', '/api/sessions', {});
    emptyStore.close();
    const cases: [string, number, string, ApiResponse][] = [
      ['crear con campos', 400, 'INVALID_REQUEST', call(deps, 'POST', '/api/sessions', { a: 1 })],
      ['id inválido', 400, 'INVALID_REQUEST', call(deps, 'GET', '/api/sessions/xx')],
      ['query inválido', 400, 'INVALID_REQUEST', call(deps, 'GET', '/api/sessions', undefined, { limit: '0' })],
      ['advance inválido', 400, 'INVALID_REQUEST', call(deps, 'POST', `/api/sessions/${open}/advance`, { count: 0 })],
      ['no existe', 404, 'SESSION_NOT_FOUND', call(deps, 'GET', `/api/sessions/${randomUUID()}`)],
      ['discard no existe', 404, 'SESSION_NOT_FOUND', call(deps, 'POST', `/api/sessions/${randomUUID()}/discard`, {})],
      ['ruta', 404, 'NOT_FOUND', call(deps, 'GET', '/api/nada')],
      ['método', 405, 'METHOD_NOT_ALLOWED', call(deps, 'PUT', '/api/sessions', {})],
      ['otra abierta', 409, 'OPEN_SESSION_EXISTS', call(deps, 'POST', '/api/sessions', {})],
      ['paso', 409, 'SESSION_STEP_MISMATCH', call(deps, 'POST', `/api/sessions/${open}/advance`, { ...body, fromStep: 9 })],
      ['advance terminada', 409, 'SESSION_FINISHED', call(deps, 'POST', `/api/sessions/${finished}/advance`, body)],
      ['discard terminada', 409, 'SESSION_FINISHED', call(deps, 'POST', `/api/sessions/${finished}/discard`, {})],
      ['advance descartada', 409, 'SESSION_DISCARDED', call(deps, 'POST', `/api/sessions/${discarded}/advance`, body)],
      ['finish descartada', 409, 'SESSION_DISCARDED', call(deps, 'POST', `/api/sessions/${discarded}/finish`, {})],
      ['sin inicio', 503, 'NO_VALID_START', noStart],
      ['interno', 500, 'INTERNAL_ERROR', call({ ...deps, store: broken }, 'GET', `/api/sessions/${randomUUID()}`)],
    ];
    expect(new Set(cases.map(([, , code]) => code)).size).toBe(10);
    for (const [label, status, code, response] of cases) {
      expect(response.status, label).toBe(status);
      expectValid(apiError, response.body, label);
      expect((response.body as { error: { code: string } }).error.code, label).toBe(code);
    }
    const exists = cases.find(([label]) => label === 'otra abierta')?.[3];
    expect((exists?.body as { error: { sessionId?: string } }).error.sessionId).toBe(open);
  });

  it('un campo de más, uno faltante o uno fuera de rango en cualquier parte de una respuesta rompe el esquema', () => {
    const r = scenario();
    const view = r.finished.body as SessionView;
    const delta = r.advanced.body as { step: number; appended: { '15m': object[]; '1h': object[] }; stop: unknown };
    const list = r.list.body as { items: object[]; nextBefore: number | null };
    const bar = view.candles['15m'][0] as object;
    const hourBar = view.candles['1h'][0] as { indicators: object };
    // control: lo de afuera es válido (si no, los casos de abajo no dirían nada)
    expectValid(sessionView, view, 'control view');
    expectValid(sessionDelta, delta, 'control delta');
    expectValid(sessionList, list, 'control list');
    // campos de más
    expectInvalid(sessionView, { ...view, openTime: 1 }, 'view.openTime');
    expectInvalid(sessionView, { ...view, startTime: 1 }, 'view.startTime');
    expectInvalid(sessionView, { ...view, candles: { ...view.candles, '15m': [{ ...bar, openTime: 1 }] } }, 'bar.openTime');
    expectInvalid(sessionView, { ...view, candles: { ...view.candles, '15m': [{ ...bar, indicators: { rsi: 1, atr: 1, emaFast: 1, emaSlow: 1, hourlyAdx: 1 } }] } }, 'indicators.hourlyAdx');
    expectInvalid(sessionView, { ...view, candles: { ...view.candles, '1h': [{ ...hourBar, indicators: { ...hourBar.indicators, rsi: 1 } }] } }, 'bar 1h con rsi');
    expectInvalid(sessionView, { ...view, truncated: { ...view.truncated, '5m': false } }, 'truncated');
    expectInvalid(sessionView, { ...view, indicatorSettings: { ...view.indicatorSettings, extra: 1 } }, 'indicatorSettings');
    expectInvalid(sessionView, { ...view, reveal: { ...view.reveal, openTime: 1 } }, 'reveal');
    expectInvalid(sessionDelta, { ...delta, openTime: 1 }, 'delta');
    expectInvalid(sessionDelta, { ...delta, appended: { ...delta.appended, '15m': [{ ...(delta.appended['15m'][0] as object), openTime: 1 }] } }, 'delta bar');
    expectInvalid(sessionDelta, { ...delta, stop: { reason: 'end_of_data', extra: 1 } }, 'stop');
    expectInvalid(sessionList, { ...list, extra: 1 }, 'list');
    expectInvalid(sessionList, { ...list, items: [{ ...(list.items[0] as object), openTime: 1 }] }, 'list item');
    expectInvalid(apiError, { error: { code: 'X', message: 'x', stack: 'at ...' } }, 'error.stack');
    expectInvalid(apiError, { error: { code: 'X', message: 'x' }, extra: 1 }, 'error extra');
    // faltantes, fuera de rango y de otro tipo
    const { seq: _seq, ...withoutSeq } = view;
    void _seq;
    expectInvalid(sessionView, withoutSeq, 'sin seq');
    const { repeated: _repeated, ...withoutRepeated } = view;
    void _repeated;
    expectInvalid(sessionView, withoutRepeated, 'sin repeated');
    const { startBarT: _startBarT, ...withoutStartBarT } = view;
    void _startBarT;
    expectInvalid(sessionView, withoutStartBarT, 'sin startBarT');
    const { m: _m, ...barWithoutM } = bar as { m: number };
    void _m;
    expectInvalid(sessionView, { ...view, candles: { ...view.candles, '15m': [barWithoutM] } }, 'bar sin m');
    expectInvalid(sessionView, { ...view, candles: { ...view.candles, '15m': [{ ...bar, m: 1440 }] } }, 'm fuera de rango');
    expectInvalid(sessionView, { ...view, candles: { ...view.candles, '15m': [{ ...bar, m: -1 }] } }, 'm negativo');
    expectInvalid(sessionView, { ...view, status: 'archived' }, 'status desconocido');
    expectInvalid(sessionView, { ...view, seq: 0 }, 'seq 0');
    expectInvalid(sessionView, { ...view, repeated: 'no' }, 'repeated de otro tipo');
  });

  it('la lista, la vista y el avance reales también se rompen al agregar una clave de tiempo de mercado', () => {
    const r = scenario();
    for (const key of ['openTime', 'closeTime', 'startTime', 'cursorTime', 'anchorTime']) {
      expectInvalid(sessionView, { ...(r.created.body as object), [key]: 1_704_067_200_000 }, `view.${key}`);
      expectInvalid(sessionDelta, { ...(r.advanced.body as object), [key]: 1_704_067_200_000 }, `delta.${key}`);
    }
  });
});

describe('fugas de fechas con seq, repeated y m', () => {
  const FORBIDDEN_KEYS = new Set(['openTime', 'closeTime', 'startTime', 'cursorTime', 'anchorTime']);
  const ISO_LIKE = /\d{4}-\d{2}-\d{2}/;
  function leaks(value: unknown, path: string, skipKeys: ReadonlySet<string> = new Set()): string[] {
    if (typeof value === 'number') return value >= 1e12 && value < 1e13 ? [`${path}=${value}`] : [];
    if (typeof value === 'string') return ISO_LIKE.test(value) ? [`${path}="${value}"`] : [];
    if (Array.isArray(value)) return value.flatMap((item, i) => leaks(item, `${path}[${i}]`, skipKeys));
    if (typeof value === 'object' && value !== null) {
      return Object.entries(value).flatMap(([key, child]) => {
        if (FORBIDDEN_KEYS.has(key)) return [`${path}.${key} (clave prohibida)`];
        return skipKeys.has(key) ? [] : leaks(child, `${path}.${key}`, skipKeys);
      });
    }
    return [];
  }

  it('crear, avanzar, descartar, leer la descartada y crear una repetida no llevan fechas reales (la lista, salvo createdAt y finishedAt)', () => {
    const deps = makeDeps({ config: practiceConfig({ rangeFrom: '2024-02-20', rangeTo: '2024-02-20' }), now: () => 1_800_000_000_000 });
    const first = call(deps, 'POST', '/api/sessions', {});
    const firstView = first.body as SessionView;
    expect(firstView.seq).toBe(1);
    expect(firstView.candles['15m'][0]?.m).toBeGreaterThanOrEqual(0); // `m` y `seq` están en la respuesta que se revisa
    expect(leaks(first.body, 'create')).toEqual([]);
    const advanced = call(deps, 'POST', `/api/sessions/${firstView.id}/advance`, { fromStep: 0, count: 5, timeframe: '1h' });
    expect(leaks(advanced.body, 'advance')).toEqual([]);
    expect(call(deps, 'POST', `/api/sessions/${firstView.id}/discard`, {}).status).toBe(204);
    expect(leaks(call(deps, 'GET', `/api/sessions/${firstView.id}`).body, 'get descartada')).toEqual([]);
    const second = call(deps, 'POST', '/api/sessions', {});
    expect((second.body as SessionView).repeated).toBe(true);
    expect((second.body as SessionView).seq).toBe(2);
    expect(leaks(second.body, 'create repetida')).toEqual([]);
    const list = call(deps, 'GET', '/api/sessions');
    expect(leaks(list.body, 'list', new Set(['createdAt', 'finishedAt']))).toEqual([]);
    expect((list.body as { items: unknown[] }).items).toHaveLength(2);
  });

  it('el detector sigue encontrando una fuga plantada junto a seq, repeated y m', () => {
    expect(leaks({ seq: 3, repeated: true, candles: [{ t: 946_684_800, m: 1425, o: 1 }], extra: 1_704_067_200_000 }, 'x')).toHaveLength(1);
    expect(leaks({ seq: 3, repeated: true, candles: [{ t: 946_684_800, m: 1425 }] }, 'x')).toEqual([]);
  });
});
