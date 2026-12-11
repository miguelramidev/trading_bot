// Diálogo de confirmación del panel de práctica (TB-46) con `<dialog>` modal: el navegador atrapa el foco, cierra con Esc y lo devuelve
// al botón que lo abrió. Lo usan el inicio (reemplazar la sesión abierta) y la barra superior (terminar la sesión).
import { useEffect, useRef, type ReactElement } from 'react';

interface ConfirmDialogProps {
  /** Id del título (lo nombra `aria-labelledby`); único en la página. */
  readonly titleId: string;
  readonly open: boolean;
  readonly title: string;
  readonly body: string;
  readonly acceptLabel: string;
  readonly cancelLabel: string;
  readonly onAccept: () => void;
  /** Se llama al elegir cancelar, con Esc o al cerrarse el diálogo por cualquier otro medio. */
  readonly onCancel: () => void;
}

/** Confirmación con dos botones: aceptar (acción) y cancelar (volver). */
export function ConfirmDialog({ titleId, open, title, body, acceptLabel, cancelLabel, onAccept, onCancel }: ConfirmDialogProps): ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={ref} className="dialog" aria-labelledby={titleId} onClose={onCancel}>
      <h2 id={titleId}>{title}</h2>
      <p>{body}</p>
      <div className="dialog__actions">
        <button type="button" onClick={onAccept}>
          {acceptLabel}
        </button>
        <button type="button" className="button--secondary" onClick={onCancel}>
          {cancelLabel}
        </button>
      </div>
    </dialog>
  );
}
