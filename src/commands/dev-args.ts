// Argumentos de `pnpm dev` (modo papel): --new-run y --take-over. Función pura; un flag desconocido es un error con la lista de los válidos.
import { parseArgs } from 'node:util';

/** Argumento inválido; el mensaje está pensado para mostrarse tal cual en la terminal. */
export class DevArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DevArgsError';
  }
}

/** Texto de ayuda de `pnpm dev`. */
export const DEV_USAGE = [
  'Uso: pnpm dev [--new-run] [--take-over]',
  '  --new-run    cierra la corrida de papel abierta y abre otra (con la configuración actual).',
  '  --take-over  toma el turno de la corrida aunque otra máquina lo tenga vivo (pide confirmación en la terminal).',
].join('\n');

/** Opciones de `pnpm dev` ya validadas. */
export interface DevArgs {
  newRun: boolean;
  takeOver: boolean;
}

/**
 * Lee los argumentos de `pnpm dev`.
 * @throws DevArgsError con un flag desconocido (lista los válidos) o con argumentos sueltos.
 */
export function parseDevArgs(argv: readonly string[]): DevArgs {
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: { 'new-run': { type: 'boolean' }, 'take-over': { type: 'boolean' } },
      strict: true,
      allowPositionals: false,
    });
    return { newRun: values['new-run'] === true, takeOver: values['take-over'] === true };
  } catch (error) {
    throw new DevArgsError(`${error instanceof Error ? error.message : String(error)}\nFlags válidos: --new-run, --take-over\n${DEV_USAGE}`);
  }
}
