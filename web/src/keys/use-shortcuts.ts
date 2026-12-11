// Hooks de teclado y visibilidad de la pantalla de práctica (TB-46): `useShortcuts` es el único `keydown` de la página y despacha
// al orquestador; `usePauseWhenHidden` pausa la reproducción al ocultar la pestaña (el navegador frena los temporizadores ocultos).
import { useEffect, useRef } from 'react';
import { keyToCommand, type ShortcutCommand, type ShortcutEvent } from './shortcuts';

/** Una acción por comando. */
export type ShortcutHandlers = Readonly<Record<ShortcutCommand, () => void>>;

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

function toShortcutEvent(event: KeyboardEvent): ShortcutEvent {
  const target = event.target;
  const targetIsEditable = target instanceof HTMLElement && (target.isContentEditable || EDITABLE_TAGS.has(target.tagName));
  const openDialogs = document.querySelectorAll('dialog[open]');
  return {
    key: event.key,
    repeat: event.repeat,
    ctrl: event.ctrlKey,
    meta: event.metaKey,
    alt: event.altKey,
    targetIsEditable,
    dialogOpen: openDialogs.length > 0,
    helpOpen: openDialogs.length === 1 && openDialogs[0]?.id === 'shortcuts-dialog',
  };
}

/**
 * Escucha el teclado y despacha el comando que corresponde. Con `Espacio` se hace `preventDefault` en `keydown` y en `keyup`:
 * si no, haría scroll o activaría además el botón que tenga el foco (reproducir se activaría dos veces).
 */
export function useShortcuts(handlers: ShortcutHandlers): void {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      const command = keyToCommand(toShortcutEvent(event));
      if (command === null) return;
      if (event.key === ' ') event.preventDefault();
      latest.current[command]();
    }
    function onKeyUp(event: KeyboardEvent): void {
      if (event.key !== ' ') return;
      if (keyToCommand({ ...toShortcutEvent(event), repeat: false }) === 'togglePlay') event.preventDefault();
    }
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
    };
  }, []);
}

/** Llama `pause` cuando la pestaña pasa a estar oculta (decisión 5 del CEO). */
export function usePauseWhenHidden(pause: () => void): void {
  const latest = useRef(pause);
  useEffect(() => {
    latest.current = pause;
  });

  useEffect(() => {
    function onVisibilityChange(): void {
      if (document.hidden) latest.current();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
}
