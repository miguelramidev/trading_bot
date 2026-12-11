// Barra superior de la pantalla de práctica: "Sesión N · vela +37 · simulado: 9 h 15 min", el último precio y "Terminar sesión"
// (a la derecha, lejos de los controles de avance), que pide confirmar con un `<dialog>` modal. Nunca muestra una fecha.
import { useState, type ReactElement } from 'react';
import { ConfirmDialog } from './ConfirmDialog';
import { elapsed } from '../format/session-time';
import { formatCount, formatPrice } from '../format/numbers';
import { practiceText } from '../text';

interface TopBarProps {
  /** Número de la sesión; `null` hasta que llega la vista. */
  readonly seq: number | null;
  readonly step: number;
  readonly price: number | null;
  readonly canFinish: boolean;
  readonly onFinish: () => void;
}

/** "+37" o "0": el número de vela respecto del inicio. */
const barLabel = (step: number): string => (step > 0 ? `+${formatCount(step)}` : formatCount(step));

/** Barra superior con el avance de la sesión. */
export function TopBar({ seq, step, price, canFinish, onFinish }: TopBarProps): ReactElement {
  const [confirming, setConfirming] = useState(false);
  return (
    <header className="topbar">
      <p className="topbar__progress">
        {seq !== null && `${practiceText.session} ${formatCount(seq)} · `}
        {practiceText.bar} {barLabel(step)} · {practiceText.simulated} {elapsed(step)}
      </p>
      <p className="topbar__price">
        {practiceText.price} {price === null ? practiceText.noValue : formatPrice(price)} {practiceText.currency}
      </p>
      <button
        type="button"
        className="button--secondary"
        disabled={!canFinish}
        onClick={() => {
          setConfirming(true);
        }}
      >
        {practiceText.finish}
      </button>
      <ConfirmDialog
        titleId="finish-title"
        open={confirming}
        title={practiceText.finishDialogTitle}
        body={practiceText.finishDialogBody}
        acceptLabel={practiceText.finish}
        cancelLabel={practiceText.finishDialogCancel}
        onAccept={() => {
          setConfirming(false);
          onFinish();
        }}
        onCancel={() => {
          setConfirming(false);
        }}
      />
    </header>
  );
}
