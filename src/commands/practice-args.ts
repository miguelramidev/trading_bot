// Argumentos de `pnpm practice`: `--port <n>` y `--help`, leídos con node:util parseArgs. Función pura: los errores salen como
// PracticeArgsError con un mensaje en español, listo para mostrarse tal cual.
import { parseArgs } from 'node:util';

/** Argumento inválido; el mensaje está pensado para mostrarse al usuario. */
export class PracticeArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PracticeArgsError';
  }
}

/** Texto de ayuda de `pnpm practice`. */
export const PRACTICE_USAGE = 'Uso: pnpm practice [--port <1024-65535>]\n  --port  puerto del servidor local (por defecto el de la configuración)\n  --help  muestra esta ayuda';

/** Argumentos ya leídos: `port` es `null` si no se pasó (se usa el de la configuración). */
export interface PracticeArgs {
  port: number | null;
  help: boolean;
}

/**
 * Lee los argumentos de la línea de comandos.
 * @throws PracticeArgsError si hay una opción desconocida o `--port` no es un entero entre 1024 y 65535.
 */
export function parsePracticeArgs(argv: readonly string[]): PracticeArgs {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: { port: { type: 'string' }, help: { type: 'boolean' } },
    }));
  } catch (error) {
    throw new PracticeArgsError(`${error instanceof Error ? error.message : String(error)}\n${PRACTICE_USAGE}`);
  }
  if (values.port === undefined) return { port: null, help: values.help === true };
  const port = /^\d+$/.test(values.port) ? Number(values.port) : Number.NaN;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new PracticeArgsError(`--port debe ser un entero entre 1024 y 65535; recibí "${values.port}".\n${PRACTICE_USAGE}`);
  }
  return { port, help: values.help === true };
}
