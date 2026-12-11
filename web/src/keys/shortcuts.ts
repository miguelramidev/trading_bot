// Atajos de teclado del panel de práctica (TB-46): traduce un evento de teclado a un comando (función pura, sin DOM).
// Se usa `event.key`, no `event.code`, para que `+`, `-` y `?` funcionen con cualquier distribución de teclado.

/** Comandos que el teclado puede disparar. TB-47 suma los de la señal. */
export type ShortcutCommand = 'step' | 'togglePlay' | 'faster' | 'slower' | 'recenter' | 'help';

/** Lo que importa de un `KeyboardEvent` para decidir el comando. */
export interface ShortcutEvent {
  readonly key: string;
  readonly repeat: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  /** El foco está en un campo de texto (`input`, `textarea`, `select` o `contenteditable`). */
  readonly targetIsEditable: boolean;
  /** Hay un `<dialog>` modal abierto (`Esc` lo maneja el propio diálogo). */
  readonly dialogOpen: boolean;
  /** El único diálogo abierto es el de ayuda: `?` lo cierra. */
  readonly helpOpen?: boolean;
}

/** Comando por tecla y si la tecla mantenida apretada lo repite. */
const COMMANDS: Readonly<Record<string, { command: ShortcutCommand; repeats: boolean }>> = {
  ArrowRight: { command: 'step', repeats: true },
  ' ': { command: 'togglePlay', repeats: false },
  '+': { command: 'faster', repeats: true },
  '=': { command: 'faster', repeats: true },
  '-': { command: 'slower', repeats: true },
  r: { command: 'recenter', repeats: false },
  R: { command: 'recenter', repeats: false },
  '?': { command: 'help', repeats: false },
};

/**
 * El comando para este evento, o `null` si no corresponde: con Ctrl, Cmd o Alt (no se pisan los atajos del navegador),
 * con el foco en un campo de texto, con un diálogo abierto, o con una tecla repetida que no se repite (por ejemplo `Espacio`).
 */
export function keyToCommand(event: ShortcutEvent): ShortcutCommand | null {
  if (event.ctrl || event.meta || event.alt || event.targetIsEditable) return null;
  if (event.dialogOpen && !(event.helpOpen === true && event.key === '?')) return null;
  const entry = COMMANDS[event.key];
  if (entry === undefined) return null;
  if (event.repeat && !entry.repeats) return null;
  return entry.command;
}
