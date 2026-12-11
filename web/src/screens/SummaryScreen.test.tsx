// Prueba el resumen de la sesión terminada (TB-46, parte 6): esqueleto, período revelado en hora de Asunción, velas recorridas,
// error de red con "Reintentar", sesión inexistente / descartada / sin `reveal`, sesión abierta (vuelve a la práctica) y "Empezar otra sesión".
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeApi, type FakeApi } from '../api/fake-api';
import { PracticeApiError } from '../api/practice-api';
import { HOME_PATH } from '../app/router';
import { SummaryScreen } from './SummaryScreen';

const httpError = (status: number, code: string): PracticeApiError => new PracticeApiError({ kind: 'http', status, code, sessionId: null });
const NETWORK = new PracticeApiError({ kind: 'network' });
const MISSING_ID = '00000000-0000-4000-8000-0000000000ff';
const NOT_FOUND_TEXT = 'No encontramos esa sesión.';

beforeEach(() => {
  window.history.replaceState(null, '', '/resumen-de-prueba');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Una sesión que avanzó `steps` velas de 15m y se terminó. */
async function finishedSession(steps = 5): Promise<{ api: FakeApi; id: string }> {
  const api = createFakeApi();
  const { id } = await api.createSession();
  // El servidor admite hasta 672 velas de 15m por avance.
  for (let done = 0; done < steps; done += 672) await api.advance(id, { fromStep: done, count: Math.min(672, steps - done), timeframe: '15m' });
  await api.finish(id);
  return { api, id };
}

describe('SummaryScreen: carga y datos', () => {
  it('muestra un esqueleto mientras carga', () => {
    const api = createFakeApi();
    vi.spyOn(api, 'getSession').mockReturnValue(new Promise(() => undefined));
    render(<SummaryScreen api={api} id={MISSING_ID} />);
    expect(screen.getByRole('status').textContent).toBe('Cargando…');
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('una sesión terminada muestra el título, el período en hora de Asunción y las velas recorridas', async () => {
    const { api, id } = await finishedSession(5);
    render(<SummaryScreen api={api} id={id} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Sesión 1 terminada' })).toBeTruthy();
    // 2023-03-14T06:00Z (horario de verano, UTC-3) y 2023-04-13T06:00Z (UTC-4), escritos a mano.
    expect(screen.getByText('Recorriste del 14 mar 2023, 03:00 al 13 abr 2023, 02:00 (hora de Asunción).')).toBeTruthy();
    expect(screen.getByText('Velas recorridas: 5 (1 h 15 min)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Empezar otra sesión' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Volver al inicio' })).toBeTruthy();
  });

  it('con cero velas recorridas no muestra NaN ni undefined', async () => {
    const { api, id } = await finishedSession(0);
    const { container } = render(<SummaryScreen api={api} id={id} />);
    expect(await screen.findByText('Velas recorridas: 0 (0 min)')).toBeTruthy();
    expect(container.textContent).not.toMatch(/undefined|NaN|null/);
  });

  it('con muchas velas usa el separador de miles de la región', async () => {
    const { api, id } = await finishedSession(2000);
    render(<SummaryScreen api={api} id={id} />);
    expect(await screen.findByText(/^Velas recorridas: 2\.000 \(/)).toBeTruthy();
  });

  it('"Volver al inicio" navega al inicio', async () => {
    const { api, id } = await finishedSession();
    render(<SummaryScreen api={api} id={id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Volver al inicio' }));
    expect(window.location.pathname).toBe(HOME_PATH);
  });
});

describe('SummaryScreen: errores', () => {
  it('un error de red muestra "Reintentar", que repite el pedido', async () => {
    const { api, id } = await finishedSession();
    api.failNext(NETWORK);
    const spy = vi.spyOn(api, 'getSession');
    render(<SummaryScreen api={api} id={id} />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('No se pudo hablar con el servidor del panel');
    expect(alert.textContent).not.toMatch(/undefined|null|network/i);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('heading', { name: 'Sesión 1 terminada' })).toBeTruthy();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('un 500 y un error de contrato también muestran el error con reintentar', async () => {
    for (const error of [httpError(500, 'INTERNAL'), new PracticeApiError({ kind: 'contract' })]) {
      const { api, id } = await finishedSession();
      api.failNext(error);
      const view = render(<SummaryScreen api={api} id={id} />);
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).not.toContain('INTERNAL');
      expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
      view.unmount();
    }
  });

  it('un 404 muestra "No encontramos esa sesión." con la salida al inicio', async () => {
    render(<SummaryScreen api={createFakeApi()} id={MISSING_ID} />);
    expect((await screen.findByRole('alert')).textContent).toContain(NOT_FOUND_TEXT);
    fireEvent.click(screen.getByRole('button', { name: 'Volver al inicio' }));
    expect(window.location.pathname).toBe(HOME_PATH);
  });

  it('un 400 INVALID_REQUEST muestra "No encontramos esa sesión." con la salida al inicio y sin "Reintentar"', async () => {
    const api = createFakeApi();
    api.failNext(httpError(400, 'INVALID_REQUEST'));
    render(<SummaryScreen api={api} id="abc" />);
    expect((await screen.findByRole('alert')).textContent).toContain(NOT_FOUND_TEXT);
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Volver al inicio' }));
    expect(window.location.pathname).toBe(HOME_PATH);
  });

  it('un 400 con otro código sigue dando el error con "Reintentar"', async () => {
    const api = createFakeApi();
    api.failNext(httpError(400, 'OTHER'));
    render(<SummaryScreen api={api} id={MISSING_ID} />);
    expect((await screen.findByRole('alert')).textContent).not.toContain(NOT_FOUND_TEXT);
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });

  it('una sesión descartada muestra "No encontramos esa sesión." y no revela fechas', async () => {
    const api = createFakeApi();
    const { id } = await api.createSession();
    await api.discard(id);
    const { container } = render(<SummaryScreen api={api} id={id} />);
    expect((await screen.findByRole('alert')).textContent).toContain(NOT_FOUND_TEXT);
    expect(container.textContent).not.toMatch(/2023|Recorriste/);
    expect(screen.queryByRole('button', { name: 'Empezar otra sesión' })).toBeNull();
  });

  it('una terminada sin `reveal` muestra "No encontramos esa sesión." en vez de fechas rotas', async () => {
    const { api, id } = await finishedSession();
    const real = await api.getSession(id);
    vi.spyOn(api, 'getSession').mockResolvedValue({ ...real, reveal: null });
    const { container } = render(<SummaryScreen api={api} id={id} />);
    expect((await screen.findByRole('alert')).textContent).toContain(NOT_FOUND_TEXT);
    expect(container.textContent).not.toMatch(/undefined|NaN|Invalid/);
  });

  it('un `reveal` con fecha inválida no rompe la pantalla ni muestra "undefined"', async () => {
    const { api, id } = await finishedSession();
    const real = await api.getSession(id);
    vi.spyOn(api, 'getSession').mockResolvedValue({ ...real, reveal: { startedAt: '', endedAt: 'x', firstVisibleAt: '' } });
    const { container } = render(<SummaryScreen api={api} id={id} />);
    await screen.findByRole('heading', { name: 'Sesión 1 terminada' });
    expect(container.textContent).not.toMatch(/undefined|NaN/);
  });
});

describe('SummaryScreen: sesión abierta', () => {
  it('una sesión abierta navega a la práctica', async () => {
    const api = createFakeApi();
    const { id } = await api.createSession();
    render(<SummaryScreen api={api} id={id} />);
    await waitFor(() => {
      expect(window.location.pathname).toBe(`/sesion/${id}`);
    });
    expect(screen.queryByRole('heading', { name: /terminada/ })).toBeNull();
  });
});

describe('SummaryScreen: empezar otra sesión', () => {
  it('mientras crea queda deshabilitado, y después navega a la sesión nueva', async () => {
    const { api, id } = await finishedSession();
    let release: () => void = () => undefined;
    const real = api.createSession.bind(api);
    const create = vi.spyOn(api, 'createSession').mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return real();
    });
    render(<SummaryScreen api={api} id={id} />);
    const button = await screen.findByRole('button', { name: 'Empezar otra sesión' });
    fireEvent.click(button);
    fireEvent.click(button);
    const busy = screen.getByRole<HTMLButtonElement>('button', { name: 'Eligiendo un punto al azar…' });
    expect(busy.disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Volver al inicio' }).disabled).toBe(true);
    await act(async () => {
      release();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(window.location.pathname).toMatch(/^\/sesion\/[0-9a-f-]{36}$/);
    });
    expect(window.location.pathname).not.toBe(`/sesion/${id}`);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['NO_VALID_START', 503],
    ['OPEN_SESSION_EXISTS', 409],
  ])('con %s vuelve al inicio, que explica qué pasa', async (code, status) => {
    const { api, id } = await finishedSession();
    render(<SummaryScreen api={api} id={id} />);
    const button = await screen.findByRole('button', { name: 'Empezar otra sesión' });
    api.failNext(httpError(status, code));
    fireEvent.click(button);
    await waitFor(() => {
      expect(window.location.pathname).toBe(HOME_PATH);
    });
  });

  it('un error de red muestra el mensaje y vuelve a habilitar el botón', async () => {
    const { api, id } = await finishedSession();
    render(<SummaryScreen api={api} id={id} />);
    const button = await screen.findByRole('button', { name: 'Empezar otra sesión' });
    api.failNext(NETWORK);
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo hablar con el servidor');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Empezar otra sesión' }).disabled).toBe(false);
    expect(window.location.pathname).toBe('/resumen-de-prueba');
    // y se puede volver a intentar
    fireEvent.click(screen.getByRole('button', { name: 'Empezar otra sesión' }));
    await waitFor(() => {
      expect(window.location.pathname).toMatch(/^\/sesion\//);
    });
  });
});

describe('SummaryScreen: robustez', () => {
  it('no actualiza el estado si se desmonta durante la carga', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { unmount } = render(<SummaryScreen api={createFakeApi()} id={MISSING_ID} />);
    unmount();
    await Promise.resolve();
    expect(errors).not.toHaveBeenCalled();
  });
});
