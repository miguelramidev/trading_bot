// Prueba la raíz del cliente (TB-46, parte 6): la ruta `/sesion/<uuid>/resumen` muestra el resumen y las fechas reales
// (con año) aparecen solo ahí: ni el inicio ni la práctica las muestran. El controlador de gráficos se reemplaza (happy-dom no tiene lienzo).
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../chart/practice-charts', () => ({
  DEFAULT_SET_DATA_THRESHOLD: 200,
  createPracticeCharts: () => ({
    reset: vi.fn(),
    append: vi.fn(),
    recenter: vi.fn(),
    destroy: vi.fn(),
    onFollowChange: () => () => undefined,
  }),
}));

import { createFakeApi } from '../api/fake-api';
import { App } from './App';
import { HOME_PATH, navigate, sessionPath, summaryPath } from './router';

const YEAR = /\b(19|20)\d{2}\b/;

beforeEach(() => {
  window.history.replaceState(null, '', HOME_PATH);
});
afterEach(cleanup);

describe('App: resumen', () => {
  it('/sesion/<uuid>/resumen muestra el resumen de la sesión terminada, con el año', async () => {
    const api = createFakeApi();
    const { id } = await api.createSession();
    await api.finish(id);
    window.history.replaceState(null, '', summaryPath(id));
    const { container } = render(<App api={api} />);
    expect(await screen.findByRole('heading', { name: 'Sesión 1 terminada' })).toBeTruthy();
    expect(container.textContent).toContain('14 mar 2023');
    expect(container.textContent).toMatch(YEAR);
  });

  it('el resumen de un id inexistente dice que no encontró la sesión', async () => {
    window.history.replaceState(null, '', summaryPath('00000000-0000-4000-8000-0000000000ff'));
    render(<App api={createFakeApi()} />);
    expect((await screen.findByRole('alert')).textContent).toContain('No encontramos esa sesión.');
  });

  it('/sesion/abc (un id que no es UUID) dice que no encontró la sesión, con salida al inicio y sin pedir nada', () => {
    const api = createFakeApi();
    const getSession = vi.spyOn(api, 'getSession');
    window.history.replaceState(null, '', '/sesion/abc');
    render(<App api={api} />);
    expect(screen.getByText('No encontramos esa sesión.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Volver al inicio' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
    expect(getSession).not.toHaveBeenCalled();
  });
});

describe('App: las fechas reales solo en el resumen', () => {
  it('el inicio (con una sesión abierta y con una terminada en el historial) no muestra año ni fechas', async () => {
    const api = createFakeApi();
    const first = await api.createSession();
    await api.finish(first.id);
    await api.createSession();
    const { container } = render(<App api={api} />);
    await screen.findByRole('heading', { name: 'Sesión en curso' });
    expect(container.textContent).not.toMatch(YEAR);
    expect(container.textContent).not.toMatch(/\b(ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)\b/i);
  });

  it('la práctica (recién creada y después de avanzar) no muestra año ni fechas', async () => {
    const api = createFakeApi();
    const { id } = await api.createSession();
    await api.advance(id, { fromStep: 0, count: 40, timeframe: '15m' });
    window.history.replaceState(null, '', sessionPath(id));
    const { container } = render(<App api={api} />);
    await screen.findByRole('button', { name: /Terminar sesión/i });
    expect(container.textContent).not.toMatch(YEAR);
    expect(container.textContent).not.toMatch(/2023|2000|Asunción \d/);
    act(() => {
      navigate(HOME_PATH);
    });
    await screen.findByRole('heading', { name: 'Sesión en curso' });
    expect(container.textContent).not.toMatch(YEAR);
  });
});
