// Prueba los hooks de teclado: `useShortcuts` (despacho, preventDefault de Espacio, campos editables, diálogo, limpieza) y `usePauseWhenHidden`.
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePauseWhenHidden, useShortcuts, type ShortcutHandlers } from './use-shortcuts';

type Spy = ReturnType<typeof vi.fn<() => void>>;

function makeHandlers(): { [K in keyof ShortcutHandlers]: Spy } {
  return { step: vi.fn<() => void>(), togglePlay: vi.fn<() => void>(), faster: vi.fn<() => void>(), slower: vi.fn<() => void>(), recenter: vi.fn<() => void>(), help: vi.fn<() => void>() };
}

function press(type: 'keydown' | 'keyup', key: string, target: EventTarget = document, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

afterEach(() => {
  document.body.innerHTML = '';
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});

describe('useShortcuts', () => {
  it('despacha cada tecla a su acción', () => {
    const handlers = makeHandlers();
    renderHook(() => {
      useShortcuts(handlers);
    });
    press('keydown', 'ArrowRight');
    press('keydown', '+');
    press('keydown', '-');
    press('keydown', 'r');
    press('keydown', '?');
    expect(handlers.step).toHaveBeenCalledTimes(1);
    expect(handlers.faster).toHaveBeenCalledTimes(1);
    expect(handlers.slower).toHaveBeenCalledTimes(1);
    expect(handlers.recenter).toHaveBeenCalledTimes(1);
    expect(handlers.help).toHaveBeenCalledTimes(1);
    expect(handlers.togglePlay).not.toHaveBeenCalled();
  });

  it('Espacio hace preventDefault en keydown y en keyup, y reproduce una sola vez', () => {
    const handlers = makeHandlers();
    renderHook(() => {
      useShortcuts(handlers);
    });
    expect(press('keydown', ' ').defaultPrevented).toBe(true);
    expect(press('keyup', ' ').defaultPrevented).toBe(true);
    expect(handlers.togglePlay).toHaveBeenCalledTimes(1);
  });

  it('otras teclas no hacen preventDefault', () => {
    renderHook(() => {
      useShortcuts(makeHandlers());
    });
    expect(press('keydown', 'ArrowRight').defaultPrevented).toBe(false);
    expect(press('keyup', 'ArrowRight').defaultPrevented).toBe(false);
  });

  it('con el foco en un input, Espacio escribe: no despacha ni hace preventDefault', () => {
    const handlers = makeHandlers();
    renderHook(() => {
      useShortcuts(handlers);
    });
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    expect(press('keydown', ' ', input).defaultPrevented).toBe(false);
    expect(press('keyup', ' ', input).defaultPrevented).toBe(false);
    press('keydown', 'r', input);
    expect(handlers.togglePlay).not.toHaveBeenCalled();
    expect(handlers.recenter).not.toHaveBeenCalled();
  });

  it('con un textarea o un contenteditable tampoco despacha', () => {
    const handlers = makeHandlers();
    renderHook(() => {
      useShortcuts(handlers);
    });
    const area = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    document.body.append(area, editable);
    press('keydown', 'ArrowRight', area);
    press('keydown', 'ArrowRight', editable);
    expect(handlers.step).not.toHaveBeenCalled();
  });

  it('un dialog abierto bloquea los atajos y deja a Espacio en paz', () => {
    const handlers = makeHandlers();
    renderHook(() => {
      useShortcuts(handlers);
    });
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    document.body.append(dialog);
    expect(press('keydown', ' ').defaultPrevented).toBe(false);
    expect(press('keyup', ' ').defaultPrevented).toBe(false);
    press('keydown', 'ArrowRight');
    expect(handlers.togglePlay).not.toHaveBeenCalled();
    expect(handlers.step).not.toHaveBeenCalled();
    dialog.removeAttribute('open');
    press('keydown', 'ArrowRight');
    expect(handlers.step).toHaveBeenCalledTimes(1);
  });

  it('con Ctrl no despacha ni hace preventDefault', () => {
    const handlers = makeHandlers();
    renderHook(() => {
      useShortcuts(handlers);
    });
    expect(press('keydown', ' ', document, { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(handlers.togglePlay).not.toHaveBeenCalled();
  });

  it('usa siempre las acciones más recientes', () => {
    const first = makeHandlers();
    const second = makeHandlers();
    const { rerender } = renderHook(({ handlers }) => {
      useShortcuts(handlers);
    }, { initialProps: { handlers: first } });
    rerender({ handlers: second });
    press('keydown', 'ArrowRight');
    expect(first.step).not.toHaveBeenCalled();
    expect(second.step).toHaveBeenCalledTimes(1);
  });

  it('al desmontar quita los listeners', () => {
    const handlers = makeHandlers();
    const removed = vi.spyOn(document, 'removeEventListener');
    const { unmount } = renderHook(() => {
      useShortcuts(handlers);
    });
    unmount();
    expect(removed).toHaveBeenCalledWith('keydown', expect.any(Function));
    expect(removed).toHaveBeenCalledWith('keyup', expect.any(Function));
    removed.mockRestore();
    expect(press('keydown', 'ArrowRight').defaultPrevented).toBe(false);
    press('keydown', ' ');
    expect(handlers.step).not.toHaveBeenCalled();
    expect(handlers.togglePlay).not.toHaveBeenCalled();
  });
});

describe('usePauseWhenHidden', () => {
  const setHidden = (hidden: boolean) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('pausa cuando la pestaña pasa a estar oculta', () => {
    const pause = vi.fn();
    renderHook(() => {
      usePauseWhenHidden(pause);
    });
    setHidden(true);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('no pausa cuando la pestaña vuelve a estar visible', () => {
    const pause = vi.fn();
    renderHook(() => {
      usePauseWhenHidden(pause);
    });
    setHidden(false);
    expect(pause).not.toHaveBeenCalled();
  });

  it('al desmontar deja de escuchar', () => {
    const pause = vi.fn();
    const { unmount } = renderHook(() => {
      usePauseWhenHidden(pause);
    });
    unmount();
    setHidden(true);
    expect(pause).not.toHaveBeenCalled();
  });
});
