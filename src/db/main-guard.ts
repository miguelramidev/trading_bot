// Guard de los comandos `:main` (db:migrate:main, db:check:main, dev:main): corre antes de ellos y
// falla si algo puede hacer que usen una base que no es la del archivo de entorno de `main`.
// Nunca imprime valores.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

/** Archivo de entorno de la rama `main` (solo lo tiene el CEO). */
const MAIN_ENV_FILE = '.env.main';

/** Variables que tienen que venir del archivo de `main`. */
const REQUIRED_FROM_FILE = ['DATABASE_URL', 'DATABASE_URL_UNPOOLED'];

/** Variables de la shell que ganarían sobre `--env-file` o harían que dotenv cambie de archivo. */
const FORBIDDEN_IN_SHELL = /^(DATABASE_URL|DOTENV_CONFIG_)/i;

/**
 * Lista los problemas que impiden usar la rama `main` con seguridad (vacía si no hay ninguno).
 * @param shellEnv variables de la shell (`process.env`).
 * @param fileContent contenido del archivo de `main`, o `undefined` si no existe.
 */
export function mainGuardProblems(
  shellEnv: Record<string, string | undefined>,
  fileContent: string | undefined,
): string[] {
  const problems: string[] = [];
  const shellNames = Object.keys(shellEnv).filter((name) => FORBIDDEN_IN_SHELL.test(name));
  if (shellNames.length > 0) {
    problems.push(
      `la shell tiene ${shellNames.join(', ')}: ganaría sobre ${MAIN_ENV_FILE}. Quitala (por ejemplo, abrí una terminal nueva).`,
    );
  }
  if (fileContent === undefined) {
    problems.push(`no existe el archivo ${MAIN_ENV_FILE} (solo lo tiene el CEO).`);
    return problems;
  }
  const fileEnv = parseEnv(fileContent);
  const missing = REQUIRED_FROM_FILE.filter((name) => (fileEnv[name] ?? '') === '');
  if (missing.length > 0) {
    problems.push(`${MAIN_ENV_FILE} no define ${missing.join(', ')}.`);
  }
  return problems;
}

/** Corre el guard con el archivo del primer argumento (para pruebas) o el de `main`. */
function runGuard(): void {
  const file = process.argv[2] ?? MAIN_ENV_FILE;
  const problems = mainGuardProblems(process.env, existsSync(file) ? readFileSync(file, 'utf8') : undefined);
  if (problems.length > 0) {
    const lines = problems.map((problem) => `  - ${problem}`);
    console.error(['Comando :main bloqueado:', ...lines].join('\n'));
    process.exit(1);
  }
}

// Solo corre como comando; al importarlo desde un test no hace nada.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) runGuard();
