// Prueba el enrutador del panel de práctica: `parseRoute`, `navigate` + `useRoute` (incluido el botón atrás) y `takeHandoff`.
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionView } from '../../../src/practice/contract';
import { createFakeApi } from '../api/fake-api';
import { HOME_PATH, navigate, parseRoute, sessionPath, summaryPath, takeHandoff, useRoute } from './router';

const ID = '00000000-0000-4000-8000-000000000001';
const OTHER = '11111111-2222-4333-8444-555555555555';

describe('parseRoute', () => {
  it('reconoce el inicio, la sesión y el resumen', () => {
    expect(parseRoute('/')).toEqual({ name: 'home' });
    expect(parseRoute(`/sesion/${ID}`)).toEqual({ name: 'session', id: ID });
    expect(parseRoute(`/sesion/${ID}/resumen`)).toEqual({ name: 'summary', id: ID });
  });

  it('ignora la barra final', () => {
    expect(parseRoute(`/sesion/${ID}/`)).toEqual({ name: 'session', id: ID });
    expect(parseRoute(`/sesion/${ID}/resumen/`)).toEqual({ name: 'summary', id: ID });
  });

  it('da not_found para ids que no son UUID y rutas desconocidas', () => {
    expect(parseRoute('/sesion/123')).toEqual({ name: 'not_found' });
    expect(parseRoute('/sesion/')).toEqual({ name: 'not_found' });
    expect(parseRoute('/sesion')).toEqual({ name: 'not_found' });
    expect(parseRoute(`/sesion/${ID}x`)).toEqual({ name: 'not_found' });
    expect(parseRoute(`/sesion/${ID}/otra`)).toEqual({ name: 'not_found' });
    expect(parseRoute('/otra')).toEqual({ name: 'not_found' });
    expect(parseRoute('/metricas')).toEqual({ name: 'not_found' });
    expect(parseRoute('')).toEqual({ name: 'not_found' });
  });

  it('las rutas que arma el enrutador vuelven a leerse igual', () => {
    expect(parseRoute(HOME_PATH)).toEqual({ name: 'home' });
    expect(parseRoute(sessionPath(OTHER))).toEqual({ name: 'session', id: OTHER });
    expect(parseRoute(summaryPath(OTHER))).toEqual({ name: 'summary', id: OTHER });
  });
});

describe('navigate y useRoute', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
  });
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('cambia la ruta al navegar', () => {
    const { result } = renderHook(() => useRoute());
    expect(result.current).toEqual({ name: 'home' });
    act(() => {
      navigate(sessionPath(ID));
    });
    expect(result.current).toEqual({ name: 'session', id: ID });
    expect(window.location.pathname).toBe(`/sesion/${ID}`);
    act(() => {
      navigate(summaryPath(ID));
    });
    expect(result.current).toEqual({ name: 'summary', id: ID });
  });

  it('sigue el botón atrás del navegador (popstate)', () => {
    const { result } = renderHook(() => useRoute());
    act(() => {
      navigate(sessionPath(ID));
    });
    act(() => {
      window.history.replaceState(null, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(result.current).toEqual({ name: 'home' });
  });

  it('una ruta desconocida da not_found', () => {
    const { result } = renderHook(() => useRoute());
    act(() => {
      navigate('/otra');
    });
    expect(result.current).toEqual({ name: 'not_found' });
  });
});

describe('takeHandoff', () => {
  async function makeView(): Promise<SessionView> {
    return createFakeApi().createSession();
  }

  beforeEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('entrega la vista solo para su id y la olvida después de usarla', async () => {
    const view = await makeView();
    navigate(sessionPath(view.id), view);
    expect(takeHandoff(view.id)).toBe(view);
    expect(takeHandoff(view.id)).toBeNull();
  });

  it('con otro id devuelve null y también la olvida', async () => {
    const view = await makeView();
    navigate(sessionPath(view.id), view);
    expect(takeHandoff(OTHER)).toBeNull();
    expect(takeHandoff(view.id)).toBeNull();
  });

  it('una navegación sin vista limpia la anterior', async () => {
    const view = await makeView();
    navigate(sessionPath(view.id), view);
    navigate(HOME_PATH);
    expect(takeHandoff(view.id)).toBeNull();
  });

  it('sin navegar antes no hay nada que entregar', () => {
    expect(takeHandoff(ID)).toBeNull();
  });
});
