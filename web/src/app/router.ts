// Enrutador propio del panel de práctica (TB-46): `parseRoute` (puro), `navigate` con la History API y `useRoute` con `useSyncExternalStore`.
// Las rutas llevan solo el id de la sesión (un UUID al azar): ni fechas ni estado. TB-48 suma `/metricas`.
import { useMemo, useSyncExternalStore } from 'react';
import type { SessionView } from '../../../src/practice/contract';

/** Pantalla a mostrar. `not_found` cubre las rutas que no existen y los ids que no son UUID. */
export type Route =
  | { readonly name: 'home' }
  | { readonly name: 'session'; readonly id: string }
  | { readonly name: 'summary'; readonly id: string }
  | { readonly name: 'not_found' };

/** Ruta del inicio. */
export const HOME_PATH = '/';

/** Ruta de la pantalla de práctica de una sesión. */
export const sessionPath = (id: string): string => `/sesion/${id}`;

/** Ruta del resumen de una sesión. */
export const summaryPath = (id: string): string => `/sesion/${id}/resumen`;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SESSION_ROUTE = new RegExp(`^/sesion/(${UUID})(/resumen)?$`, 'i');

/** Qué pantalla corresponde a un `pathname`. Una barra final se ignora. */
export function parseRoute(path: string): Route {
  const clean = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  if (clean === HOME_PATH) return { name: 'home' };
  const match = SESSION_ROUTE.exec(clean);
  const id = match?.[1];
  if (id === undefined) return { name: 'not_found' };
  return match?.[2] === undefined ? { name: 'session', id } : { name: 'summary', id };
}

const listeners = new Set<() => void>();
/** Vista recién creada que viaja con la navegación (en memoria, no en `history.state`: al recargar quedaría vieja). */
let handoff: SessionView | null = null;

/** Va a `path`. Con `view` (la sesión recién creada), la pantalla de destino no pide `GET` otra vez (ver `takeHandoff`). */
export function navigate(path: string, view?: SessionView): void {
  handoff = view ?? null;
  window.history.pushState(null, '', path);
  listeners.forEach((listener) => {
    listener();
  });
}

/** Entrega la vista que traía la última navegación si es de la sesión `id`, y la olvida. Devuelve `null` si no hay (por ejemplo, tras recargar). */
export function takeHandoff(id: string): SessionView | null {
  const view = handoff?.id === id ? handoff : null;
  handoff = null;
  return view;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
  };
}

/** La ruta actual; se actualiza con `navigate` y con el botón atrás del navegador. */
export function useRoute(): Route {
  const path = useSyncExternalStore(subscribe, () => window.location.pathname);
  return useMemo(() => parseRoute(path), [path]);
}
