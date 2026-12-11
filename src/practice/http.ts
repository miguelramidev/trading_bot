// Rutas JSON del panel de práctica (TB-46, docs/design/TB-46-panel-replay-servidor.md, sección "API"). `handle` no sabe de sockets:
// recibe un pedido ya leído y devuelve estado + cuerpo, así se prueba llamándolo directo. `checkBorder` lleva las comprobaciones de
// `Host`, `Origin` y `Content-Type` que usa `server.ts`. Ninguna respuesta de una sesión abierta lleva horas de mercado.
import type { Logger } from 'pino';
import { z } from 'zod';
import type { IntradayData } from '../backtest/intraday-data.js';
import type { PracticeConfig } from '../config/practice.js';
import { advanceBody, emptyBody, listQuery, type SessionListItem } from './contract.js';
import { advanceSession, createSession, discardSession, finishSession, sessionView, type PracticeSession } from './session.js';
import type { PracticeStore } from './store.js';

/** Pedido ya leído del socket: el cuerpo es el JSON parseado (`undefined` si vino vacío). */
export interface ApiRequest {
  method: string;
  /** Ruta sin query, ya sin la parte `?...`. */
  path: string;
  query: Record<string, string>;
  /** Nombres de cabecera en minúscula. */
  headers: Record<string, string | undefined>;
  body: unknown;
}

/** Respuesta de la API: el cuerpo es JSON serializable, o `undefined` en un 204. */
export interface ApiResponse {
  status: number;
  body: unknown;
}

/** Lo que `handle` necesita de afuera: datos, store, azar, reloj, ids y logger. */
export interface HandleDeps {
  data: IntradayData;
  config: PracticeConfig;
  store: PracticeStore;
  random: () => number;
  newId: () => string;
  /** Hora real de la máquina, ms UTC. */
  now: () => number;
  logger: Logger;
}

/** Respuesta de error con el formato único `{ error: { code, message } }`; `extra` suma campos al error (por ejemplo `sessionId`). */
export function errorResponse(status: number, code: string, message: string, extra: Record<string, unknown> = {}): ApiResponse {
  return { status, body: { error: { code, message, ...extra } } };
}

const sessionId = z.guid();
/** Resumen corto de lo que falló en Zod, sin trazas. */
function invalid(error: z.ZodError): ApiResponse {
  const detail = error.issues.map((issue) => `${issue.path.join('.') || 'cuerpo'}: ${issue.message}`).join('; ');
  return errorResponse(400, 'INVALID_REQUEST', `Pedido inválido: ${detail}`);
}

function discardedError(): ApiResponse {
  return errorResponse(409, 'SESSION_DISCARDED', 'La sesión fue descartada.');
}

function notFound(): ApiResponse {
  return errorResponse(404, 'SESSION_NOT_FOUND', 'No existe esa sesión de práctica.');
}

/** Un cuerpo vacío vale como `{}`. */
function bodyOrEmpty(body: unknown): unknown {
  return body === undefined ? {} : body;
}

function listItem(session: PracticeSession): SessionListItem {
  return {
    id: session.id,
    seq: session.seq,
    status: session.status,
    repeated: session.repeated,
    step: session.step,
    createdAt: session.createdAt,
    finishedAt: session.finishedAt,
  };
}

function createRoute(request: ApiRequest, deps: HandleDeps): ApiResponse {
  const parsed = emptyBody.safeParse(bodyOrEmpty(request.body));
  if (!parsed.success) return invalid(parsed.error);
  const seen = deps.store.seenSpans(deps.config.initialHistoryDays);
  const created = createSession(deps.data, deps.config, { random: deps.random, newId: deps.newId, now: deps.now() }, seen);
  if (!created.ok) return errorResponse(503, created.code, 'Ningún sorteo cayó en un punto de la historia sin huecos. Probá de nuevo.');
  const inserted = deps.store.insert(created.session, JSON.stringify(deps.config));
  if (!inserted.ok && inserted.code === 'OPEN_SESSION_EXISTS') {
    const open = deps.store.getOpen();
    return errorResponse(409, 'OPEN_SESSION_EXISTS', 'Ya hay una sesión abierta: retomala o terminala antes de crear otra.', {
      sessionId: open?.id ?? null,
    });
  }
  if (!inserted.ok) throw new Error(`No se pudo guardar la sesión: ${inserted.code}`);
  return { status: 201, body: sessionView(inserted.session, deps.data, deps.config) };
}

function listRoute(request: ApiRequest, deps: HandleDeps): ApiResponse {
  const parsed = listQuery.safeParse(request.query);
  if (!parsed.success) return invalid(parsed.error);
  const { limit, before, status } = parsed.data;
  // atajo: `before` es solo un `createdAt`; dos sesiones creadas en el mismo ms se podrían saltear entre páginas (una sola persona, no pasa).
  const rows = deps.store.list({
    limit: limit + 1,
    ...(before === undefined ? {} : { before: { createdAt: before, id: '' } }),
    ...(status === undefined ? {} : { status }),
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { status: 200, body: { items: page.map(listItem), nextBefore: rows.length > limit && last !== undefined ? last.createdAt : null } };
}

function getRoute(id: string, deps: HandleDeps): ApiResponse {
  const session = deps.store.get(id);
  if (session === null) return notFound();
  return { status: 200, body: sessionView(session, deps.data, deps.config) };
}

function advanceRoute(id: string, request: ApiRequest, deps: HandleDeps): ApiResponse {
  const parsed = advanceBody.safeParse(request.body);
  if (!parsed.success) return invalid(parsed.error);
  const { fromStep, count, timeframe } = parsed.data;
  const max = deps.config.maxAdvance[timeframe];
  if (count > max) return errorResponse(400, 'INVALID_REQUEST', `Pedido inválido: count: no puede pasar de ${max} velas de ${timeframe}.`);
  const session = deps.store.get(id);
  if (session === null) return notFound();
  if (session.status === 'finished') return errorResponse(409, 'SESSION_FINISHED', 'La sesión ya terminó.');
  if (session.status === 'discarded') return discardedError();
  const mismatch = errorResponse(409, 'SESSION_STEP_MISMATCH', 'El paso no coincide con el de la sesión: pedí el estado y seguí desde ahí.');
  if (session.step !== fromStep) return mismatch;
  const advanced = advanceSession(session, deps.data, deps.config, { count, timeframe });
  if (!deps.store.update(advanced.session, fromStep)) return mismatch;
  return { status: 200, body: advanced.delta };
}

function finishRoute(id: string, request: ApiRequest, deps: HandleDeps): ApiResponse {
  const parsed = emptyBody.safeParse(bodyOrEmpty(request.body));
  if (!parsed.success) return invalid(parsed.error);
  const session = deps.store.get(id);
  if (session === null) return notFound();
  if (session.status === 'discarded') return discardedError();
  if (session.status === 'finished') return { status: 200, body: sessionView(session, deps.data, deps.config) };
  const finished = finishSession(session, deps.now());
  if (!deps.store.update(finished, session.step)) {
    return errorResponse(409, 'SESSION_STEP_MISMATCH', 'La sesión cambió mientras se terminaba: pedí el estado y probá de nuevo.');
  }
  return { status: 200, body: sessionView(finished, deps.data, deps.config) };
}

function discardRoute(id: string, request: ApiRequest, deps: HandleDeps): ApiResponse {
  const parsed = emptyBody.safeParse(bodyOrEmpty(request.body));
  if (!parsed.success) return invalid(parsed.error);
  const session = deps.store.get(id);
  if (session === null) return notFound();
  if (session.status === 'finished') return errorResponse(409, 'SESSION_FINISHED', 'La sesión ya terminó: no se puede descartar.');
  if (session.status === 'discarded') return { status: 204, body: undefined };
  if (!deps.store.update(discardSession(session, deps.now()), session.step)) {
    return errorResponse(409, 'SESSION_STEP_MISMATCH', 'La sesión cambió mientras se descartaba: pedí el estado y probá de nuevo.');
  }
  return { status: 204, body: undefined };
}

const SESSION_PATH = /^\/api\/sessions\/([^/]+)(?:\/(advance|finish|discard))?$/;

/** Despacha según método y ruta; devuelve `null` si la ruta no es de la API. */
function route(request: ApiRequest, deps: HandleDeps): ApiResponse | null {
  const { method, path } = request;
  if (path === '/api/sessions') {
    if (method === 'POST') return createRoute(request, deps);
    if (method === 'GET') return listRoute(request, deps);
    return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Método no permitido.');
  }
  const match = SESSION_PATH.exec(path);
  if (match === null) return null;
  const idResult = sessionId.safeParse(match[1]);
  if (!idResult.success) return invalid(idResult.error);
  const id = idResult.data;
  const action = match[2];
  const expected = action === undefined ? 'GET' : 'POST';
  if (method !== expected) return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Método no permitido.');
  if (action === 'advance') return advanceRoute(id, request, deps);
  if (action === 'finish') return finishRoute(id, request, deps);
  if (action === 'discard') return discardRoute(id, request, deps);
  return getRoute(id, deps);
}

/** Atiende un pedido de la API. Un error inesperado se registra y sale como 500 `INTERNAL_ERROR` sin detalle. */
export function handle(request: ApiRequest, deps: HandleDeps): ApiResponse {
  try {
    return route(request, deps) ?? errorResponse(404, 'NOT_FOUND', 'No existe esa ruta.');
  } catch (error) {
    deps.logger.error({ err: error, method: request.method, path: request.path }, 'practice_internal_error');
    return errorResponse(500, 'INTERNAL_ERROR', 'Error interno del servidor.');
  }
}

/** Hosts y orígenes propios de un servidor en `port`. */
function ownHosts(port: number): string[] {
  return [`127.0.0.1:${port}`, `localhost:${port}`];
}

/**
 * Comprobaciones del borde de red, antes de enrutar: `Host` propio (421, contra DNS rebinding) y, en los `POST`, `Origin` propio si viene
 * (403) y `Content-Type: application/json` (415). Devuelve la respuesta de error o `null` si el pedido pasa.
 */
export function checkBorder(request: Pick<ApiRequest, 'method' | 'headers'>, port: number): ApiResponse | null {
  const hosts = ownHosts(port);
  const host = request.headers.host;
  if (host === undefined || !hosts.includes(host)) return errorResponse(421, 'MISDIRECTED_REQUEST', 'Host no permitido.');
  if (request.method !== 'POST') return null;
  const origin = request.headers.origin;
  if (origin !== undefined && !hosts.map((own) => `http://${own}`).includes(origin)) {
    return errorResponse(403, 'FORBIDDEN_ORIGIN', 'Origen no permitido.');
  }
  const contentType = (request.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') return errorResponse(415, 'UNSUPPORTED_MEDIA_TYPE', 'El cuerpo tiene que ser application/json.');
  return null;
}
