// Diálogo de ayuda de atajos (`?`) de la pantalla de práctica: `<dialog>` modal con la tabla de teclas; el foco vuelve solo al botón que lo abrió.
import { useEffect, useRef, type ReactElement } from 'react';
import { SHORTCUT_HELP, practiceText } from '../text';

interface ShortcutsDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

/** Tabla de atajos en un diálogo. `Esc` lo cierra (lo maneja el navegador) y avisa por `onClose`. */
export function ShortcutsDialog({ open, onClose }: ShortcutsDialogProps): ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={ref} id="shortcuts-dialog" className="dialog" aria-labelledby="shortcuts-title" onClose={onClose}>
      <h2 id="shortcuts-title">{practiceText.shortcutsTitle}</h2>
      <table className="shortcuts-table">
        <tbody>
          {SHORTCUT_HELP.map((item) => (
            <tr key={item.keys}>
              <th scope="row">
                <kbd>{item.keys}</kbd>
              </th>
              <td>{item.action}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="dialog__actions">
        <button type="button" onClick={onClose}>
          {practiceText.closeDialog}
        </button>
      </div>
    </dialog>
  );
}
