// Panel lateral de la pantalla de práctica (360 px). En TB-46 solo muestra las velas recorridas y los atajos más usados;
// TB-47 pone acá la tarjeta de señal y la lista de decisiones.
import type { ReactElement } from 'react';
import { formatCount } from '../format/numbers';
import { SHORTCUT_HELP, practiceText } from '../text';

interface SidePanelProps {
  readonly step: number;
  readonly onOpenShortcuts: () => void;
}

/** Los atajos que se usan todo el tiempo (sin `R` ni `Esc`, que están en la ayuda). */
const MAIN_SHORTCUTS = SHORTCUT_HELP.slice(0, 3);

/** Panel lateral con el avance y los atajos. */
export function SidePanel({ step, onOpenShortcuts }: SidePanelProps): ReactElement {
  return (
    <aside className="side-panel" aria-label={practiceText.sidePanelLabel}>
      <p>
        {practiceText.barsTraveled} <strong>{formatCount(step)}</strong>
      </p>
      <ul className="side-panel__shortcuts">
        {MAIN_SHORTCUTS.map((item) => (
          <li key={item.keys}>
            <kbd>{item.keys}</kbd> {item.action}
          </li>
        ))}
      </ul>
      <button type="button" className="button--secondary" onClick={onOpenShortcuts}>
        {practiceText.shortcuts}
      </button>
    </aside>
  );
}
