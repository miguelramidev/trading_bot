// Prueba la pantalla de inicio del panel de práctica: esqueleto, error con reintentar, sesión en curso, crear sin doble envío,
// confirmación de reemplazo (diálogo), faltan velas (503 NO_VALID_START con comandos copiables) y errores `contract`.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeApi, type FakeApi } from '../api/fake-api';
import { PracticeApiError, type PracticeApi } from '../api/practice-api';
import { HOME_PATH } from '../app/router';
import { CACHE_COMMANDS } from '../text';
import { HomeScreen } from './HomeScreen';

const httpError = (status: number, code: string): PracticeApiError => new PracticeApiError({ kind: 'http', status, code, sessionId: null });
const NETWORK = new PracticeApiError({ kind: 'network' });

beforeEach(() => {
  window.history.replaceState(null, '', HOME_PATH);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function withOpenSession(): Promise<{ api: FakeApi; id: string }> {
  const api = createFakeApi();
  const view = await api.createSession();
  return { api, id: view.id };
}

async function loaded(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByText('Cargando…')).toBeNull();
  });
}

describe('HomeScreen: carga', () => {
  it('muestra un esqueleto mientras carga', () => {
    const api = createFakeApi();
    vi.spyOn(api, 'listSessions').mockReturnValue(new Promise(() => undefined));
    render(<HomeScreen api={api} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Panel de práctica' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Cargando…');
    expect(screen.queryByRole('button', { name: 'Empezar sesión nueva' })).toBeNull();
  });

  it('pide solo la sesión abierta', async () => {
    const api = createFakeApi();
    const spy = vi.spyOn(api, 'listSessions');
    render(<HomeScreen api={api} />);
    await loaded();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toEqual({ status: 'open', limit: 1 });
  });

  it('sin sesión abierta muestra solo "Empezar sesión nueva"', async () => {
    render(<HomeScreen api={createFakeApi()} />);
    expect(await screen.findByRole('button', { name: 'Empezar sesión nueva' })).toBeTruthy();
    expect(screen.queryByText('Sesión en curso')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continuar' })).toBeNull();
  });

  it('un error de red muestra el mensaje con "Reintentar", que vuelve a pedir', async () => {
    const api = createFakeApi();
    api.failNext(NETWORK);
    render(<HomeScreen api={api} />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('No se pudo hablar con el servidor del panel');
    expect(alert.textContent).not.toMatch(/undefined|null|NETWORK|network/);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('button', { name: 'Empezar sesión nueva' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('un error de contrato se trata como error del servidor', async () => {
    const api = createFakeApi();
    api.failNext(new PracticeApiError({ kind: 'contract' }));
    render(<HomeScreen api={api} />);
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo hablar con el servidor del panel');
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });

  it('un 500 también muestra el error con reintentar, sin código técnico', async () => {
    const api = createFakeApi();
    api.failNext(httpError(500, 'INTERNAL'));
    render(<HomeScreen api={api} />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toContain('INTERNAL');
  });
});

describe('HomeScreen: sesión en curso', () => {
  it('muestra la tarjeta con "Sesión N · vela +K" y "Continuar" navega a la sesión', async () => {
    const { api, id } = await withOpenSession();
    await api.advance(id, { fromStep: 0, count: 5, timeframe: '15m' });
    render(<HomeScreen api={api} />);
    expect(await screen.findByRole('heading', { name: 'Sesión en curso' })).toBeTruthy();
    expect(screen.getByText('Sesión 1 · vela +5')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(window.location.pathname).toBe(`/sesion/${id}`);
  });

  it('con vela 0 muestra "vela 0", sin signo', async () => {
    const { api } = await withOpenSession();
    render(<HomeScreen api={api} />);
    expect(await screen.findByText('Sesión 1 · vela 0')).toBeTruthy();
  });

  it('"Descartar sesión" llama a discard y la tarjeta desaparece', async () => {
    const { api, id } = await withOpenSession();
    const discard = vi.spyOn(api, 'discard');
    render(<HomeScreen api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Descartar sesión' }));
    await waitFor(() => {
      expect(screen.queryByText('Sesión en curso')).toBeNull();
    });
    expect(discard).toHaveBeenCalledWith(id);
    expect(screen.getByRole('button', { name: 'Empezar sesión nueva' })).toBeTruthy();
  });

  it('si descartar falla, la tarjeta sigue y se muestra el error', async () => {
    const { api } = await withOpenSession();
    render(<HomeScreen api={api} />);
    const button = await screen.findByRole('button', { name: 'Descartar sesión' });
    api.failNext(NETWORK);
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo hablar con el servidor');
    expect(screen.getByText('Sesión en curso')).toBeTruthy();
  });
});

describe('HomeScreen: crear sesión', () => {
  it('mientras crea, el botón queda deshabilitado con su texto, y navega con la sesión nueva', async () => {
    const api = createFakeApi();
    let release: () => void = () => undefined;
    const real = api.createSession.bind(api);
    vi.spyOn(api, 'createSession').mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return real();
    });
    render(<HomeScreen api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Empezar sesión nueva' }));
    const busy = screen.getByRole('button', { name: 'Eligiendo un punto al azar…' });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      release();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(window.location.pathname).toMatch(/^\/sesion\/[0-9a-f-]{36}$/);
    });
  });

  it('un doble clic no crea dos sesiones', async () => {
    const api = createFakeApi();
    const create = vi.spyOn(api, 'createSession');
    render(<HomeScreen api={api} />);
    const button = await screen.findByRole('button', { name: 'Empezar sesión nueva' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => {
      expect(window.location.pathname).toMatch(/^\/sesion\//);
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect((await api.listSessions({ status: 'open' })).items).toHaveLength(1);
  });

  it('un 409 OPEN_SESSION_EXISTS recarga y muestra la sesión abierta', async () => {
    const api = createFakeApi();
    render(<HomeScreen api={api} />);
    const button = await screen.findByRole('button', { name: 'Empezar sesión nueva' });
    await api.createSession(); // se abre otra por otro lado
    fireEvent.click(button);
    expect(await screen.findByRole('heading', { name: 'Sesión en curso' })).toBeTruthy();
    expect(window.location.pathname).toBe('/');
  });

  it('un error de red al crear muestra el error y deja volver a intentar', async () => {
    const api = createFakeApi();
    render(<HomeScreen api={api} />);
    const button = await screen.findByRole('button', { name: 'Empezar sesión nueva' });
    api.failNext(NETWORK);
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo hablar con el servidor');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Empezar sesión nueva' }).disabled).toBe(false);
  });
});

describe('HomeScreen: reemplazar la sesión abierta', () => {
  async function openDialog(api: FakeApi): Promise<HTMLElement> {
    render(<HomeScreen api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Empezar sesión nueva' }));
    return screen.findByRole('dialog', { name: '¿Empezar otra sesión?' });
  }

  it('"Empezar" abre el diálogo con título accesible; "Volver" no crea nada', async () => {
    const { api } = await withOpenSession();
    const create = vi.spyOn(api, 'createSession');
    const dialog = await openDialog(api);
    expect(dialog.getAttribute('aria-labelledby')).toBe('replace-title');
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByText('Sesión en curso')).toBeTruthy();
  });

  it('"Descartar y empezar otra" descarta, crea y navega', async () => {
    const { api, id } = await withOpenSession();
    const discard = vi.spyOn(api, 'discard');
    const create = vi.spyOn(api, 'createSession');
    await openDialog(api);
    fireEvent.click(screen.getByRole('button', { name: 'Descartar y empezar otra' }));
    await waitFor(() => {
      expect(window.location.pathname).toMatch(/^\/sesion\//);
    });
    expect(discard).toHaveBeenCalledWith(id);
    expect(create).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).not.toBe(`/sesion/${id}`);
  });

  it('Esc cierra el diálogo y el foco vuelve al botón "Empezar"', async () => {
    const { api } = await withOpenSession();
    render(<HomeScreen api={api} />);
    const start = await screen.findByRole('button', { name: 'Empezar sesión nueva' });
    start.focus();
    fireEvent.click(start);
    const dialog = await screen.findByRole('dialog');
    // El navegador cierra un <dialog> modal con Esc disparando `cancel` y luego `close`.
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    (dialog as HTMLDialogElement).close();
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(document.activeElement).toBe(start);
  });
});

describe('HomeScreen: faltan velas (503 NO_VALID_START)', () => {
  async function failToStart(): Promise<void> {
    const api = createFakeApi();
    render(<HomeScreen api={api} />);
    const button = await screen.findByRole('button', { name: 'Empezar sesión nueva' });
    api.failNext(httpError(503, 'NO_VALID_START'));
    fireEvent.click(button);
    await screen.findByRole('heading', { name: 'Faltan velas en la caché local.' });
  }

  it('muestra los comandos y "Volver a revisar", sin el botón de empezar', async () => {
    await failToStart();
    for (const command of CACHE_COMMANDS) expect(screen.getByText(command)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Copiar comando' })).toHaveLength(CACHE_COMMANDS.length);
    expect(screen.getByRole('button', { name: 'Volver a revisar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Empezar sesión nueva' })).toBeNull();
  });

  it('los comandos cubren lo que dicen docs/practice.md y src/commands/practice.ts (5m, 15m, 1h, 1d y funding)', async () => {
    await failToStart();
    const text = CACHE_COMMANDS.join('\n');
    // practice.ts pide 5m, 15m, 1h y 1d de BTCUSDT con candles:sync y además funding:sync.
    for (const interval of ['5m', '15m', '1h', '1d']) expect(text).toContain(`--interval ${interval}`);
    expect(text).toContain('--symbol BTCUSDT');
    expect(text).toContain('funding:sync');
    // cada comando es de pnpm y va por separado (sin encadenar)
    for (const command of CACHE_COMMANDS) {
      expect(command.startsWith('pnpm ')).toBe(true);
      expect(command).not.toMatch(/&&|;/);
    }
  });

  it('"Copiar comando" copia el comando y el botón pasa a "Comando copiado"', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await failToStart();
    fireEvent.click(screen.getAllByRole('button', { name: 'Copiar comando' })[0] as HTMLElement);
    expect(await screen.findByRole('button', { name: 'Comando copiado' })).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(CACHE_COMMANDS[0]);
    expect(screen.getAllByRole('button', { name: 'Copiar comando' })).toHaveLength(CACHE_COMMANDS.length - 1);
  });

  it('si el portapapeles falla, el botón sigue diciendo "Copiar comando"', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await failToStart();
    fireEvent.click(screen.getAllByRole('button', { name: 'Copiar comando' })[0] as HTMLElement);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalled();
    });
    expect(screen.queryByRole('button', { name: 'Comando copiado' })).toBeNull();
  });

  it('"Volver a revisar" reintenta crear la sesión', async () => {
    const api = createFakeApi();
    render(<HomeScreen api={api} />);
    const button = await screen.findByRole('button', { name: 'Empezar sesión nueva' });
    api.failNext(httpError(503, 'NO_VALID_START'));
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('button', { name: 'Volver a revisar' }));
    await waitFor(() => {
      expect(window.location.pathname).toMatch(/^\/sesion\//);
    });
  });
});

describe('HomeScreen: robustez', () => {
  it('no actualiza el estado si se desmonta durante la carga', async () => {
    const api: PracticeApi = createFakeApi();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { unmount } = render(<HomeScreen api={api} />);
    unmount();
    await Promise.resolve();
    expect(errors).not.toHaveBeenCalled();
  });
});
