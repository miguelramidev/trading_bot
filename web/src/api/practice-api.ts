// Cliente de la API del panel de práctica (TB-46): la interfaz `PracticeApi`, la implementación real con `fetch` y los errores tipados.
// Toda respuesta se valida con los esquemas del contrato compartido (`src/practice/contract`); lo que no cumple es un error `contract`.
// Ninguna pantalla muestra el `message` ni el `code` del servidor: cada una traduce el tipo de error a sus textos.
import type { z } from 'zod';
import {
  apiError,
  sessionDelta,
  sessionList,
  sessionView,
  type AdvanceBody,
  type ListQuery,
  type SessionDelta,
  type SessionList,
  type SessionView,
} from '../../../src/practice/contract';

/** Códigos de error del servidor que el cliente distingue; cualquier otro llega igual como `string` en `failure.code`. */
export const ERROR_CODES = {
  openSessionExists: 'OPEN_SESSION_EXISTS',
  stepMismatch: 'SESSION_STEP_MISMATCH',
  finished: 'SESSION_FINISHED',
  discarded: 'SESSION_DISCARDED',
  notFound: 'SESSION_NOT_FOUND',
  noValidStart: 'NO_VALID_START',
  /** El pedido no es válido (por ejemplo, un id de sesión que no es UUID). */
  invalidRequest: 'INVALID_REQUEST',
} as const;

/** Código de un error HTTP cuyo cuerpo no cumple el formato de error del servidor (por ejemplo, un 502 de un proxy). */
export const UNKNOWN_ERROR_CODE = 'UNKNOWN_ERROR';

/** Por qué falló un pedido: el servidor respondió con error (`http`), no hubo respuesta (`network`, incluye el tiempo límite) o la respuesta no cumple el contrato (`contract`). */
export type ApiFailure =
  | { readonly kind: 'http'; readonly status: number; readonly code: string; readonly sessionId: string | null }
  | { readonly kind: 'network' }
  | { readonly kind: 'contract' };

/** Error de la API del panel. Lleva `failure` para distinguir el caso; su `message` es técnico y no se muestra al usuario. */
export class PracticeApiError extends Error {
  readonly failure: ApiFailure;

  constructor(failure: ApiFailure) {
    super(failure.kind === 'http' ? `practice api: HTTP ${failure.status} ${failure.code}` : `practice api: ${failure.kind}`);
    this.name = 'PracticeApiError';
    this.failure = failure;
  }
}

/** `true` si `error` es un error HTTP del servidor con ese código (por ejemplo `ERROR_CODES.stepMismatch`). */
export function isApiErrorCode(error: unknown, code: string): error is PracticeApiError {
  return error instanceof PracticeApiError && error.failure.kind === 'http' && error.failure.code === code;
}

/** Opciones por pedido: `signal` cancela el pedido (el llamador recibe el motivo de la cancelación, no un `PracticeApiError`). */
export interface RequestOptions {
  readonly signal?: AbortSignal;
}

/** Filtros de la lista de sesiones, los mismos que `GET /api/sessions`. */
export type ListSessionsQuery = Partial<Pick<ListQuery, 'status' | 'limit' | 'before'>>;

/** Lo que el cliente necesita de la API del panel. La implementan `createHttpApi` (servidor real) y `createFakeApi` (memoria). */
export interface PracticeApi {
  /** `POST /api/sessions`. 409 `OPEN_SESSION_EXISTS` (con `sessionId`) si ya hay una abierta; 503 `NO_VALID_START`. */
  createSession(opts?: RequestOptions): Promise<SessionView>;
  /** `GET /api/sessions`, de la más nueva a la más vieja. */
  listSessions(query: ListSessionsQuery, opts?: RequestOptions): Promise<SessionList>;
  /** `GET /api/sessions/:id`. 404 `SESSION_NOT_FOUND`. */
  getSession(id: string, opts?: RequestOptions): Promise<SessionView>;
  /** `POST /api/sessions/:id/advance`. 409 `SESSION_STEP_MISMATCH` si `fromStep` no es el actual; 409 `SESSION_FINISHED` o `SESSION_DISCARDED`. */
  advance(id: string, body: AdvanceBody, opts?: RequestOptions): Promise<SessionDelta>;
  /** `POST /api/sessions/:id/finish`: la vista con `reveal`. Idempotente. */
  finish(id: string, opts?: RequestOptions): Promise<SessionView>;
  /** `POST /api/sessions/:id/discard` (204). Idempotente; 409 `SESSION_FINISHED` si ya estaba terminada. */
  discard(id: string, opts?: RequestOptions): Promise<void>;
}

/** Dependencias de `createHttpApi`; todas tienen valor por defecto. */
export interface HttpApiDeps {
  /** Prefijo de las rutas: vacío usa el mismo origen (uso normal y proxy de desarrollo). */
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  /** Tiempo límite de cada pedido en ms (15 s: crear una sesión es lo más lento). */
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

interface Exchange {
  readonly status: number;
  readonly ok: boolean;
  readonly text: string;
}

/** Crea el cliente real. Rutas relativas (`/api/...`), `Content-Type: application/json` en los `POST`, tiempo límite y cancelación. */
export function createHttpApi(deps: HttpApiDeps = {}): PracticeApi {
  const baseUrl = deps.baseUrl ?? '';
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch: typeof fetch = deps.fetch ?? ((input, init) => fetch(input, init));

  async function exchange(method: 'GET' | 'POST', path: string, body: unknown, opts: RequestOptions | undefined): Promise<Exchange> {
    const caller = opts?.signal;
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
    try {
      const init: RequestInit = { method, signal };
      if (method === 'POST') {
        init.headers = { 'Content-Type': 'application/json' };
        init.body = JSON.stringify(body ?? {});
      }
      const res = await doFetch(`${baseUrl}${path}`, init);
      return { status: res.status, ok: res.ok, text: await res.text() };
    } catch {
      if (caller?.aborted) throw caller.reason;
      throw new PracticeApiError({ kind: 'network' });
    }
  }

  function httpFailure(res: Exchange): PracticeApiError {
    try {
      const parsed = apiError.safeParse(JSON.parse(res.text));
      if (parsed.success) {
        const { code, sessionId } = parsed.data.error;
        return new PracticeApiError({ kind: 'http', status: res.status, code, sessionId: sessionId ?? null });
      }
    } catch {
      // Cuerpo que no es JSON: se trata como un error sin código conocido.
    }
    return new PracticeApiError({ kind: 'http', status: res.status, code: UNKNOWN_ERROR_CODE, sessionId: null });
  }

  async function json<T>(schema: z.ZodType<T>, method: 'GET' | 'POST', path: string, body?: unknown, opts?: RequestOptions): Promise<T> {
    const res = await exchange(method, path, body, opts);
    if (!res.ok) throw httpFailure(res);
    try {
      const parsed = schema.safeParse(JSON.parse(res.text));
      if (parsed.success) return parsed.data;
    } catch {
      // JSON inválido: es lo mismo que una respuesta que no cumple el esquema.
    }
    throw new PracticeApiError({ kind: 'contract' });
  }

  const sessionPath = (id: string, action: string): string => `/api/sessions/${encodeURIComponent(id)}${action}`;

  return {
    createSession: (opts) => json(sessionView, 'POST', '/api/sessions', {}, opts),
    listSessions: (query, opts) => {
      const params = new URLSearchParams();
      if (query.status !== undefined) params.set('status', query.status);
      if (query.limit !== undefined) params.set('limit', String(query.limit));
      if (query.before !== undefined) params.set('before', String(query.before));
      const qs = params.toString();
      return json(sessionList, 'GET', qs === '' ? '/api/sessions' : `/api/sessions?${qs}`, undefined, opts);
    },
    getSession: (id, opts) => json(sessionView, 'GET', sessionPath(id, ''), undefined, opts),
    advance: (id, body, opts) => json(sessionDelta, 'POST', sessionPath(id, '/advance'), body, opts),
    finish: (id, opts) => json(sessionView, 'POST', sessionPath(id, '/finish'), {}, opts),
    discard: async (id, opts) => {
      const res = await exchange('POST', sessionPath(id, '/discard'), {}, opts);
      if (!res.ok) throw httpFailure(res);
    },
  };
}
