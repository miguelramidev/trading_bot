// Prueba el diálogo de confirmación (TB-46, parte 6): abre como modal, aceptar y cancelar llaman a su acción, Esc cancela,
// el título nombra al diálogo (aria-labelledby) y se cierra al pasar `open` a falso.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup(open: boolean) {
  const onAccept = vi.fn();
  const onCancel = vi.fn();
  const ui = (isOpen: boolean) => (
    <ConfirmDialog
      titleId="mi-titulo"
      open={isOpen}
      title="¿Terminar la sesión?"
      body="Vas a ver las fechas reales."
      acceptLabel="Terminar"
      cancelLabel="Volver"
      onAccept={onAccept}
      onCancel={onCancel}
    />
  );
  const view = render(ui(open));
  return { onAccept, onCancel, rerender: (isOpen: boolean) => { view.rerender(ui(isOpen)); } };
}

describe('ConfirmDialog', () => {
  it('con open llama a showModal y muestra el título, el cuerpo y los dos botones', () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
    setup(true);
    expect(showModal).toHaveBeenCalledTimes(1);
    const dialog = screen.getByRole('dialog', { name: '¿Terminar la sesión?' });
    expect(dialog.textContent).toContain('Vas a ver las fechas reales.');
    expect(screen.getByRole('button', { name: 'Terminar' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Volver' })).toBeTruthy();
  });

  it('cerrado no se muestra ni llama a showModal', () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
    setup(false);
    expect(showModal).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('aceptar llama a onAccept y solo a ese', () => {
    const { onAccept, onCancel } = setup(true);
    fireEvent.click(screen.getByRole('button', { name: 'Terminar' }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('cancelar llama a onCancel y no a onAccept', () => {
    const { onAccept, onCancel } = setup(true);
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onAccept).not.toHaveBeenCalled();
  });

  it('Esc llama a onCancel (el navegador cierra el <dialog> y dispara "close")', () => {
    const { onAccept, onCancel } = setup(true);
    const dialog = screen.getByRole<HTMLDialogElement>('dialog');
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    dialog.close();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onAccept).not.toHaveBeenCalled();
  });

  it('aria-labelledby apunta al título', () => {
    setup(true);
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-labelledby')).toBe('mi-titulo');
    const title = screen.getByRole('heading', { name: '¿Terminar la sesión?' });
    expect(title.id).toBe('mi-titulo');
  });

  it('al pasar open a falso se cierra el diálogo, y al volver a abrir se muestra otra vez', () => {
    const { rerender } = setup(true);
    expect(screen.getByRole('dialog')).toBeTruthy();
    rerender(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(true);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
