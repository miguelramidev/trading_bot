// Barra de controles de la pantalla de práctica: avanzar una vela, reproducir o pausar y velocidad. Solo avanza: no hay retroceso.
// El lugar de "Próxima señal" (TB-47) queda a la derecha, libre (`controls__spacer`).
import type { ReactElement } from 'react';
import { SPEEDS, type Speed } from '../session/speed';
import { practiceText, speedLabel } from '../text';

interface ControlsProps {
  /** `false` mientras carga o con un error de carga: todo deshabilitado. */
  readonly ready: boolean;
  readonly playing: boolean;
  readonly atEnd: boolean;
  readonly speed: Speed;
  readonly onStep: () => void;
  readonly onTogglePlay: () => void;
  readonly onSlower: () => void;
  readonly onFaster: () => void;
}

/** Controles de avance. Las velocidades de los extremos deshabilitan su botón. */
export function Controls({ ready, playing, atEnd, speed, onStep, onTogglePlay, onSlower, onFaster }: ControlsProps): ReactElement {
  const canAdvance = ready && !atEnd;
  return (
    <div className="controls" role="group" aria-label={practiceText.controlsLabel}>
      <button type="button" onClick={onStep} disabled={!canAdvance || playing}>
        {practiceText.stepOnce}
      </button>
      <button type="button" className="button--primary" onClick={onTogglePlay} disabled={!canAdvance}>
        {playing ? practiceText.pause : practiceText.play}
      </button>
      <span className="controls__speed">
        <button type="button" onClick={onSlower} disabled={!ready || speed === SPEEDS[0]} aria-label={practiceText.speedDown}>
          -
        </button>
        <span>{speedLabel(speed)}</span>
        <button type="button" onClick={onFaster} disabled={!ready || speed === SPEEDS[SPEEDS.length - 1]} aria-label={practiceText.speedUp}>
          +
        </button>
      </span>
      <span className="controls__spacer" />
    </div>
  );
}
