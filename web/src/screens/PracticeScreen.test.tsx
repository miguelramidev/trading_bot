// Prueba la pantalla de práctica (TB-46, parte 5): carga y estados (cargando, error, inexistente, terminada, fin de los datos, error al avanzar),
// avance por botón y teclado, reproducir con Espacio sin doble disparo, velocidad, ayuda de atajos, recentrar, terminar con confirmación,
// pausa al ocultar la pestaña, anuncios de aria-live, entrega de la vista creada (sin GET), ausencia de fechas y accesibilidad por roles.
// El controlador de gráficos se reemplaza (happy-dom no tiene lienzo); la API es `createFakeApi`.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

interface FakeCharts {
  reset: Mock<(view: unknown) => void>;
  append: Mock<(appended: { '15m': unknown[]; '1h': unknown[] }) => void>;
  recenter: Mock<() => void>;
  destroy: Mock<() => void>;
}

const chartsMock = vi.hoisted(() => ({ instances: [] as FakeCharts[] }));

vi.mock('../chart/practice-charts', () => ({
  DEFAULT_SET_DATA_THRESHOLD: 200,
  createPracticeCharts: () => {
    const instance = { reset: vi.fn(), append: vi.fn(), recenter: vi.fn(), destroy: vi.fn() };
    chartsMock.instances.push(instance);
    return { ...instance, onFollowChange: () => () => undefined };
  },
}));

import { createFakeApi, type FakeApi } from '../api/fake-api';
import { PracticeApiError } from '../api/practice-api';
import { HOME_PATH, navigate, sessionPath, summaryPath } from '../app/router';
import { PracticeScreen } from './PracticeScreen';

const NETWORK = new PracticeApiError({ kind: 'network' });
const MISSING_ID = '00000000-0000-4000-8000-0000000000ff';

beforeEach(() => {
  window.history.replaceState(null, '', HOME_PATH);
  chartsMock.instances.length = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});

/** API con una sesión abierta creada y la pantalla montada y cargada. */
async function openScreen(options: Parameters<typeof createFakeApi>[0] = {}): Promise<{ api: FakeApi; id: string }> {
  const api = createFakeApi(options);
  const view = await api.createSession();
  render(<PracticeScreen api={api} id={view.id} />);
  await screen.findByText(/Sesión 1 · vela 0/);
  return { api, id: view.id };
}

const button = (name: string): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name });
const key = (k: string, init: KeyboardEventInit = {}): boolean => fireEvent.keyDown(document.body, { key: k, ...init });
const live = (): HTMLElement => {
  const region = document.querySelector<HTMLElement>('[aria-live="polite"]');
  if (region === null) throw new Error('falta la región aria-live');
  return region;
};

describe('PracticeScreen: carga', () => {
  it('mientras carga deshabilita los controles y muestra "Cargando velas…"', () => {
    const api = createFakeApi();
    vi.spyOn(api, 'getSession').mockReturnValue(new Promise(() => undefined));
    render(<PracticeScreen api={api} id={MISSING_ID} />);
    expect(screen.getByText('Cargando velas…')).toBeTruthy();
    expect(button('Avanzar una vela (→)').disabled).toBe(true);
    expect(button('Reproducir (Espacio)').disabled).toBe(true);
    expect(button('Bajar velocidad (-)').disabled).toBe(true);
    expect(button('Subir velocidad (+)').disabled).toBe(true);
    expect(button('Terminar sesión').disabled).toBe(true);
  });

  it('mientras carga, las teclas no mandan pedidos', () => {
    const api = createFakeApi();
    vi.spyOn(api, 'getSession').mockReturnValue(new Promise(() => undefined));
    const advance = vi.spyOn(api, 'advance');
    render(<PracticeScreen api={api} id={MISSING_ID} />);
    key('ArrowRight');
    key(' ');
    expect(advance).not.toHaveBeenCalled();
  });

  it('listo: muestra "Sesión 1 · vela 0", habilita los controles y dibuja la vista en los gráficos', async () => {
    await openScreen();
    expect(screen.getByText(/Sesión 1 · vela 0 · simulado:/)).toBeTruthy();
    expect(screen.queryByText('Cargando velas…')).toBeNull();
    expect(button('Avanzar una vela (→)').disabled).toBe(false);
    expect(button('Reproducir (Espacio)').disabled).toBe(false);
    expect(button('Terminar sesión').disabled).toBe(false);
    expect(screen.getByText(/Precio [\d.]+,\d\d USDT/)).toBeTruthy();
    expect(chartsMock.instances).toHaveLength(1);
    expect(chartsMock.instances[0]?.reset).toHaveBeenCalledTimes(1);
  });

  it('con la vista entregada por la navegación no pide GET', async () => {
    const api = createFakeApi();
    const view = await api.createSession();
    const get = vi.spyOn(api, 'getSession');
    navigate(sessionPath(view.id), view);
    render(<PracticeScreen api={api} id={view.id} />);
    await screen.findByText(/Sesión 1 · vela 0/);
    expect(get).not.toHaveBeenCalled();
    expect(chartsMock.instances[0]?.reset).toHaveBeenCalledTimes(1);
  });

  it('un error de red al cargar muestra el mensaje con "Reintentar", sin texto técnico, y reintentar carga', async () => {
    const api = createFakeApi();
    const view = await api.createSession();
    api.failNext(NETWORK);
    render(<PracticeScreen api={api} id={view.id} />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('No se pudo hablar con el servidor del panel. Revisá que siga corriendo en tu computadora.');
    expect(alert.textContent).not.toMatch(/undefined|null|NaN|NETWORK|network/);
    fireEvent.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    await screen.findByText(/Sesión 1 · vela 0/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('un error de contrato o un 500 al cargar también muestra el error con "Reintentar"', async () => {
    const api = createFakeApi();
    const view = await api.createSession();
    api.failNext(new PracticeApiError({ kind: 'http', status: 500, code: 'INTERNAL', sessionId: null }));
    render(<PracticeScreen api={api} id={view.id} />);
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo hablar con el servidor del panel');
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });

  it('una sesión inexistente muestra "No encontramos esa sesión." y "Volver al inicio" lleva al inicio', async () => {
    render(<PracticeScreen api={createFakeApi()} id={MISSING_ID} />);
    expect((await screen.findByRole('alert')).textContent).toContain('No encontramos esa sesión.');
    window.history.replaceState(null, '', sessionPath(MISSING_ID));
    fireEvent.click(screen.getByRole('button', { name: 'Volver al inicio' }));
    expect(window.location.pathname).toBe(HOME_PATH);
  });

  it('una sesión descartada se trata como inexistente', async () => {
    const api = createFakeApi();
    const view = await api.createSession();
    await api.discard(view.id);
    render(<PracticeScreen api={api} id={view.id} />);
    expect((await screen.findByRole('alert')).textContent).toContain('No encontramos esa sesión.');
  });

  it('una sesión ya terminada navega al resumen', async () => {
    const api = createFakeApi();
    const view = await api.createSession();
    await api.finish(view.id);
    render(<PracticeScreen api={api} id={view.id} />);
    await waitFor(() => {
      expect(window.location.pathname).toBe(summaryPath(view.id));
    });
  });
});

describe('PracticeScreen: avanzar', () => {
  it('"Avanzar una vela" suma una vela, la manda a los gráficos y anuncia', async () => {
    const { api } = await openScreen();
    const advance = vi.spyOn(api, 'advance');
    fireEvent.click(button('Avanzar una vela (→)'));
    await screen.findByText(/vela \+1 /);
    expect(advance).toHaveBeenCalledTimes(1);
    expect(advance.mock.calls[0]?.[1]).toEqual({ fromStep: 0, count: 1, timeframe: '15m' });
    const append = chartsMock.instances[0]?.append;
    expect(append).toHaveBeenCalledTimes(1);
    expect(append?.mock.calls[0]?.[0]['15m']).toHaveLength(1);
    await waitFor(() => {
      expect(live().textContent).toBe('Avanzaste una vela.');
    });
  });

  it('la flecha derecha suma una vela', async () => {
    await openScreen();
    key('ArrowRight');
    await screen.findByText(/vela \+1 /);
    key('ArrowRight');
    await screen.findByText(/vela \+2 /);
  });

  it('dos flechas seguidas con un pedido en vuelo mandan un solo pedido', async () => {
    const { api } = await openScreen();
    const advance = vi.spyOn(api, 'advance');
    key('ArrowRight');
    key('ArrowRight');
    await screen.findByText(/vela \+1 /);
    expect(advance).toHaveBeenCalledTimes(1);
  });

  it('un error al avanzar muestra "No se pudo avanzar. Reintentá." con "Reintentar" y no llama a append', async () => {
    const { api } = await openScreen();
    api.failNext(NETWORK);
    fireEvent.click(button('Avanzar una vela (→)'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('No se pudo avanzar. Reintentá.');
    expect(alert.textContent).not.toMatch(/undefined|null|NaN|network/i);
    expect(chartsMock.instances[0]?.append).not.toHaveBeenCalled();
    expect(screen.getByText(/vela 0 /)).toBeTruthy();
  });

  it('"Reintentar" después de un error al avanzar repite y avanza', async () => {
    const { api } = await openScreen();
    api.failNext(NETWORK);
    fireEvent.click(button('Avanzar una vela (→)'));
    const alert = await screen.findByRole('alert');
    fireEvent.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    await screen.findByText(/vela \+1 /);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(chartsMock.instances[0]?.append).toHaveBeenCalledTimes(1);
  });

  it('un 500 al avanzar muestra el mismo aviso, sin código técnico', async () => {
    const { api } = await openScreen();
    api.failNext(new PracticeApiError({ kind: 'http', status: 500, code: 'INTERNAL', sessionId: null }));
    fireEvent.click(button('Avanzar una vela (→)'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toMatch(/500|INTERNAL/);
  });

  it('fin de los datos: aparece la barra con "Terminar sesión" y avanzar y reproducir quedan deshabilitados', async () => {
    await openScreen({ runBars: 2 });
    fireEvent.click(button('Avanzar una vela (→)'));
    await screen.findByText(/vela \+1 /);
    fireEvent.click(button('Avanzar una vela (→)'));
    const bar = await screen.findByRole('status');
    expect(bar.textContent).toContain('Llegaste al final de los datos. No hay más velas para recorrer.');
    expect(within(bar).getByRole('button', { name: 'Terminar sesión' })).toBeTruthy();
    expect(button('Avanzar una vela (→)').disabled).toBe(true);
    expect(button('Reproducir (Espacio)').disabled).toBe(true);
  });

  it('en el fin de los datos las teclas de avanzar y reproducir no mandan pedidos', async () => {
    const { api } = await openScreen({ runBars: 1 });
    fireEvent.click(button('Avanzar una vela (→)'));
    await screen.findByRole('status');
    const advance = vi.spyOn(api, 'advance');
    key('ArrowRight');
    key(' ');
    expect(advance).not.toHaveBeenCalled();
  });

  it('el fin de los datos se anuncia en aria-live', async () => {
    await openScreen({ runBars: 1 });
    fireEvent.click(button('Avanzar una vela (→)'));
    await screen.findByRole('status');
    await waitFor(() => {
      expect(live().textContent).toBe('Llegaste al final de los datos. No hay más velas para recorrer.');
    });
  });

  it('"Terminar sesión" de la barra de fin de datos termina y va al resumen', async () => {
    const { id } = await openScreen({ runBars: 1 });
    fireEvent.click(button('Avanzar una vela (→)'));
    const bar = await screen.findByRole('status');
    fireEvent.click(within(bar).getByRole('button', { name: 'Terminar sesión' }));
    await waitFor(() => {
      expect(window.location.pathname).toBe(summaryPath(id));
    });
  });
});

describe('PracticeScreen: reproducir', () => {
  it('Espacio alterna reproducir y pausar, y hace preventDefault en keydown y keyup', async () => {
    await openScreen();
    button('Reproducir (Espacio)').focus();
    expect(fireEvent.keyDown(document.activeElement ?? document.body, { key: ' ' })).toBe(false);
    expect(fireEvent.keyUp(document.activeElement ?? document.body, { key: ' ' })).toBe(false);
    expect(button('Pausar (Espacio)')).toBeTruthy();
    // Un Espacio mantenido apretado (repeat) no alterna otra vez.
    fireEvent.keyDown(document.body, { key: ' ', repeat: true });
    expect(button('Pausar (Espacio)')).toBeTruthy();
    key(' ');
    expect(button('Reproducir (Espacio)')).toBeTruthy();
    await waitFor(() => {
      expect(live().textContent).toBe('Pausado.');
    });
  });

  it('Espacio con el foco en un botón no lo activa además del atajo: un solo ciclo de reproducción', async () => {
    const { api } = await openScreen();
    const advance = vi.spyOn(api, 'advance');
    const play = button('Reproducir (Espacio)');
    play.focus();
    const down = fireEvent.keyDown(play, { key: ' ' });
    const up = fireEvent.keyUp(play, { key: ' ' });
    expect(down || up).toBe(false);
    await waitFor(() => {
      expect(advance).toHaveBeenCalledTimes(1);
    });
    expect(button('Pausar (Espacio)')).toBeTruthy();
  });

  it('reproduciendo, el botón de avanzar una vela queda deshabilitado y la flecha no manda pedidos', async () => {
    const { api } = await openScreen();
    fireEvent.click(button('Reproducir (Espacio)'));
    await screen.findByText(/vela \+1 /);
    expect(button('Avanzar una vela (→)').disabled).toBe(true);
    const advance = vi.spyOn(api, 'advance');
    key('ArrowRight');
    expect(advance).not.toHaveBeenCalled();
    fireEvent.click(button('Pausar (Espacio)'));
  });

  it('reproduce a 2 velas/s con un pedido por intervalo y nunca dos a la vez', async () => {
    const { api } = await openScreen();
    const advance = vi.spyOn(api, 'advance');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => {
      key(' ');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(advance).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(advance).toHaveBeenCalledTimes(3);
    await act(async () => {
      key(' ');
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(advance).toHaveBeenCalledTimes(3);
  });

  it('+ y - cambian la velocidad y deshabilitan los extremos', async () => {
    await openScreen();
    expect(screen.getByText('Velocidad: 2 velas/s')).toBeTruthy();
    key('+');
    expect(screen.getByText('Velocidad: 5 velas/s')).toBeTruthy();
    key('+');
    key('+');
    expect(screen.getByText('Velocidad: 20 velas/s')).toBeTruthy();
    expect(button('Subir velocidad (+)').disabled).toBe(true);
    expect(button('Bajar velocidad (-)').disabled).toBe(false);
    key('+');
    expect(screen.getByText('Velocidad: 20 velas/s')).toBeTruthy();
    for (let i = 0; i < 4; i++) key('-');
    expect(screen.getByText('Velocidad: 1 velas/s')).toBeTruthy();
    expect(button('Bajar velocidad (-)').disabled).toBe(true);
    expect(button('Subir velocidad (+)').disabled).toBe(false);
  });

  it('los botones de velocidad hacen lo mismo que las teclas', async () => {
    await openScreen();
    fireEvent.click(button('Subir velocidad (+)'));
    expect(screen.getByText('Velocidad: 5 velas/s')).toBeTruthy();
    fireEvent.click(button('Bajar velocidad (-)'));
    fireEvent.click(button('Bajar velocidad (-)'));
    expect(screen.getByText('Velocidad: 1 velas/s')).toBeTruthy();
  });

  it('al ocultar la pestaña pausa la reproducción', async () => {
    await openScreen();
    fireEvent.click(button('Reproducir (Espacio)'));
    expect(button('Pausar (Espacio)')).toBeTruthy();
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    fireEvent(document, new Event('visibilitychange'));
    expect(button('Reproducir (Espacio)')).toBeTruthy();
  });

  it('al salir de la pantalla se detiene la reproducción', async () => {
    const { api } = await openScreen();
    fireEvent.click(button('Reproducir (Espacio)'));
    await screen.findByText(/vela \+1 /);
    cleanup();
    const advance = vi.spyOn(api, 'advance');
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(advance).not.toHaveBeenCalled();
  });
});

describe('PracticeScreen: ayuda, recentrar y terminar', () => {
  it('? abre la ayuda de atajos con su título y Esc la cierra', async () => {
    await openScreen();
    expect(screen.queryByRole('dialog')).toBeNull();
    key('?');
    const dialog = await screen.findByRole('dialog', { name: 'Atajos de teclado' });
    expect(dialog.getAttribute('aria-labelledby')).toBe('shortcuts-title');
    expect(within(dialog).getByText('Reproducir o pausar')).toBeTruthy();
    // El navegador cierra un <dialog> modal con Esc disparando `cancel` y luego `close`.
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    (dialog as HTMLDialogElement).close();
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('con la ayuda abierta las teclas de avanzar no mandan pedidos', async () => {
    const { api } = await openScreen();
    const advance = vi.spyOn(api, 'advance');
    key('?');
    await screen.findByRole('dialog');
    key('ArrowRight');
    key(' ');
    expect(advance).not.toHaveBeenCalled();
  });

  it('"Atajos: ?" abre la ayuda y "Cerrar" la cierra devolviendo el foco', async () => {
    await openScreen();
    const opener = button('Atajos: ?');
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole('dialog', { name: 'Atajos de teclado' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(document.activeElement).toBe(opener);
  });

  it('? con la ayuda abierta la oculta (la ayuda dice "Mostrar u ocultar esta ayuda")', async () => {
    await openScreen();
    key('?');
    await screen.findByRole('dialog');
    key('?');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('R y r llaman a recenter del gráfico', async () => {
    await openScreen();
    const recenter = chartsMock.instances[0]?.recenter;
    key('r');
    expect(recenter).toHaveBeenCalledTimes(1);
    key('R');
    expect(recenter).toHaveBeenCalledTimes(2);
  });

  it('Ctrl+R no recentra (queda para el navegador)', async () => {
    await openScreen();
    key('r', { ctrlKey: true });
    expect(chartsMock.instances[0]?.recenter).not.toHaveBeenCalled();
  });

  it('"Terminar sesión" abre el diálogo y "Seguir en la sesión" lo cierra devolviendo el foco al botón, sin terminar', async () => {
    const { api } = await openScreen();
    const finish = vi.spyOn(api, 'finish');
    const open = button('Terminar sesión');
    open.focus();
    fireEvent.click(open);
    const dialog = await screen.findByRole('dialog', { name: '¿Terminar la sesión?' });
    expect(dialog.textContent).toContain('Se revela el período y ya no vas a poder seguir avanzando.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir en la sesión' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(document.activeElement).toBe(open);
    expect(finish).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe(HOME_PATH);
  });

  it('al confirmar termina la sesión y navega a /sesion/<id>/resumen', async () => {
    const { api, id } = await openScreen();
    const finish = vi.spyOn(api, 'finish');
    fireEvent.click(button('Terminar sesión'));
    const dialog = await screen.findByRole('dialog', { name: '¿Terminar la sesión?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Terminar sesión' }));
    await waitFor(() => {
      expect(window.location.pathname).toBe(`/sesion/${id}/resumen`);
    });
    expect(finish).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledWith(id);
  });

  it('un error al terminar muestra el aviso con "Reintentar" y no navega', async () => {
    const { api } = await openScreen();
    fireEvent.click(button('Terminar sesión'));
    const dialog = await screen.findByRole('dialog');
    api.failNext(NETWORK);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Terminar sesión' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('No se pudo terminar la sesión. Reintentá.');
    expect(window.location.pathname).toBe(HOME_PATH);
  });
});

describe('PracticeScreen: anuncios (aria-live)', () => {
  it('la región es polite y no se actualiza en cada vela de la reproducción', async () => {
    await openScreen();
    expect(live().getAttribute('aria-live')).toBe('polite');
    expect(live().textContent).toBe('');
    fireEvent.click(button('Reproducir (Espacio)'));
    await screen.findByText(/vela \+1 /);
    expect(live().textContent).toBe('');
    fireEvent.click(button('Pausar (Espacio)'));
  });

  it('dos anuncios iguales seguidos se leen los dos (el nodo se vuelve a crear)', async () => {
    await openScreen();
    fireEvent.click(button('Avanzar una vela (→)'));
    await waitFor(() => {
      expect(live().textContent).toBe('Avanzaste una vela.');
    });
    const first = live().querySelector('p');
    fireEvent.click(button('Avanzar una vela (→)'));
    await screen.findByText(/vela \+2 /);
    await waitFor(() => {
      expect(live().querySelector('p')).not.toBe(first);
    });
    expect(live().textContent).toBe('Avanzaste una vela.');
  });
});

describe('PracticeScreen: sin fechas', () => {
  const MONTHS = /enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|january|february|march|april|june|july|august|september|october|november|december/i;
  const MONTH_ABBREVIATIONS = /\b(ene|feb|abr|may|jun|jul|ago|sep|set|oct|nov|dic|jan|apr|aug|dec)\b/i;
  const YEAR = /\b(19|20)\d\d\b/;

  /** Todo el texto que ve o lee el usuario: el contenido y las etiquetas accesibles. */
  function visibleText(): string {
    const labels = Array.from(document.querySelectorAll('[aria-label]')).map((el) => el.getAttribute('aria-label') ?? '');
    return `${document.body.textContent ?? ''}\n${labels.join('\n')}`;
  }

  it('nunca muestra un año ni un nombre de mes, ni al cargar ni después de avanzar varias veces', async () => {
    await openScreen();
    expect(visibleText()).not.toMatch(YEAR);
    for (let i = 1; i <= 5; i++) {
      fireEvent.click(button('Avanzar una vela (→)'));
      await screen.findByText(new RegExp(`vela \\+${i} `));
      const text = visibleText();
      expect(text).not.toMatch(YEAR);
      expect(text).not.toMatch(MONTHS);
      expect(text).not.toMatch(MONTH_ABBREVIATIONS);
    }
  });

  it('tampoco al abrir la ayuda ni el diálogo de terminar, ni muestra undefined, NaN o null', async () => {
    await openScreen();
    fireEvent.click(button('Avanzar una vela (→)'));
    await screen.findByText(/vela \+1 /);
    key('?');
    await screen.findByRole('dialog');
    let text = visibleText();
    expect(text).not.toMatch(YEAR);
    expect(text).not.toMatch(MONTHS);
    expect(text).not.toMatch(/undefined|NaN|\bnull\b/);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    fireEvent.click(button('Terminar sesión'));
    await screen.findByRole('dialog');
    text = visibleText();
    expect(text).not.toMatch(YEAR);
    expect(text).not.toMatch(MONTHS);
  });

  it('con un cambio de horario en el medio (minuto del día corrido) tampoco aparece una fecha', async () => {
    await openScreen({ dstShift: { afterStep: 1, minutes: 60 } });
    for (let i = 1; i <= 3; i++) {
      fireEvent.click(button('Avanzar una vela (→)'));
      await screen.findByText(new RegExp(`vela \\+${i} `));
    }
    expect(visibleText()).not.toMatch(YEAR);
  });
});

describe('PracticeScreen: accesibilidad por roles', () => {
  it('los controles tienen nombre accesible y están agrupados', async () => {
    await openScreen();
    const group = screen.getByRole('group', { name: 'Controles de avance' });
    for (const name of ['Avanzar una vela (→)', 'Reproducir (Espacio)', 'Bajar velocidad (-)', 'Subir velocidad (+)']) {
      expect(within(group).getByRole('button', { name })).toBeTruthy();
    }
    expect(screen.getByRole('complementary', { name: 'Panel lateral' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Gráficos' })).toBeTruthy();
  });

  it('cada gráfico es una imagen con etiqueta que usa el resumen de la última vela, sin undefined ni NaN', async () => {
    await openScreen();
    const chart15m = screen.getByRole('img', { name: /^Gráfico de 15 minutos/ });
    const chart1h = screen.getByRole('img', { name: /^Gráfico de 1 hora, solo velas cerradas/ });
    expect(chart15m.getAttribute('aria-label')).toMatch(/Última vela: cierre [\d.]+,\d\d/);
    expect(`${chart15m.getAttribute('aria-label')}${chart1h.getAttribute('aria-label')}`).not.toMatch(/undefined|NaN|null/);
  });

  it('el área de gráficos queda marcada como ocupada mientras carga', () => {
    const api = createFakeApi();
    vi.spyOn(api, 'getSession').mockReturnValue(new Promise(() => undefined));
    render(<PracticeScreen api={api} id={MISSING_ID} />);
    expect(screen.getByRole('region', { name: 'Gráficos', busy: true })).toBeTruthy();
  });

  it('los diálogos están nombrados por su título (aria-labelledby apunta a un encabezado que existe)', async () => {
    await openScreen();
    key('?');
    const help = await screen.findByRole('dialog', { name: 'Atajos de teclado' });
    const helpTitle = document.getElementById(help.getAttribute('aria-labelledby') ?? '');
    expect(helpTitle?.tagName).toBe('H2');
    (help as HTMLDialogElement).close();
    fireEvent.click(button('Terminar sesión'));
    const finish = await screen.findByRole('dialog', { name: '¿Terminar la sesión?' });
    const finishTitle = document.getElementById(finish.getAttribute('aria-labelledby') ?? '');
    expect(finishTitle?.tagName).toBe('H2');
  });

  it('el orden de foco va de la barra superior a los controles y al panel lateral, sin tabindex positivos', async () => {
    await openScreen();
    const names = screen
      .getAllByRole('button')
      .filter((b) => !b.hasAttribute('disabled'))
      .map((b) => b.textContent);
    const finish = names.indexOf('Terminar sesión');
    const step = names.indexOf('Avanzar una vela (→)');
    const play = names.indexOf('Reproducir (Espacio)');
    const shortcuts = names.indexOf('Atajos: ?');
    expect(finish).toBeGreaterThanOrEqual(0);
    expect(finish).toBeLessThan(step);
    expect(step).toBeLessThan(play);
    expect(play).toBeLessThan(shortcuts);
    expect(document.querySelectorAll('[tabindex]:not([tabindex="0"]):not([tabindex="-1"])')).toHaveLength(0);
  });

  it('el aviso de error se anuncia como alert y lleva texto, no solo color', async () => {
    const { api } = await openScreen();
    api.failNext(NETWORK);
    fireEvent.click(button('Avanzar una vela (→)'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent?.trim().length).toBeGreaterThan(10);
  });
});
