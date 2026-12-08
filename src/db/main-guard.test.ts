// Prueba el guard de los comandos :main: mainGuardProblems (pura) y el comando como subproceso con un archivo temporal; ningún mensaje trae valores.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mainGuardProblems } from './main-guard.js';

const FULL_FILE = 'DATABASE_URL=postgres://u:FILESECRET1@ep-a.neon.tech/db\nDATABASE_URL_UNPOOLED=postgres://u:FILESECRET2@ep-b.neon.tech/db\n';

describe('mainGuardProblems', () => {
  it('no reporta nada con la shell limpia y el archivo completo', () => {
    expect(mainGuardProblems({ PATH: '/bin', HOME: '/h' }, FULL_FILE)).toEqual([]);
  });

  it.each([
    ['DATABASE_URL en la shell', { DATABASE_URL: 'postgres://u:SHELLSECRET@x/db' }, 'DATABASE_URL'],
    ['DATABASE_URL_UNPOOLED en la shell', { DATABASE_URL_UNPOOLED: 'postgres://u:SHELLSECRET@x/db' }, 'DATABASE_URL_UNPOOLED'],
    ['DOTENV_CONFIG_PATH en la shell', { DOTENV_CONFIG_PATH: '/otro/SHELLSECRET.env' }, 'DOTENV_CONFIG_PATH'],
  ])('reporta un solo problema por %s y nombra la variable sin su valor', (_name, shell, variable) => {
    const problems = mainGuardProblems(shell, FULL_FILE);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(variable);
    expect(problems.join('\n')).not.toContain('SHELLSECRET');
  });

  it.each([
    ['database_url', 'postgres://u:SHELLSECRET@x/db'],
    ['Database_Url_Unpooled', 'postgres://u:SHELLSECRET@x/db'],
    ['dotenv_config_path', '/otro/SHELLSECRET.env'],
  ])('detecta %s en minúsculas o mixto (Windows no distingue mayúsculas) sin imprimir su valor', (name, value) => {
    const problems = mainGuardProblems({ [name]: value }, FULL_FILE);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(name);
    expect(problems.join('\n')).not.toContain('SHELLSECRET');
  });

  it('reporta un solo problema si el archivo no existe', () => {
    const problems = mainGuardProblems({}, undefined);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('.env.main');
  });

  it('reporta un problema que nombra la variable que falta en el archivo', () => {
    const problems = mainGuardProblems({}, 'DATABASE_URL=postgres://u:FILESECRET1@ep-a.neon.tech/db\n');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('DATABASE_URL_UNPOOLED');
    expect(problems.join('\n')).not.toContain('FILESECRET1');
  });

  it('reporta un problema si una variable del archivo está vacía', () => {
    const problems = mainGuardProblems({}, 'DATABASE_URL=\nDATABASE_URL_UNPOOLED=postgres://u:FILESECRET2@ep-b.neon.tech/db\n');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('DATABASE_URL');
    expect(problems.join('\n')).not.toContain('FILESECRET2');
  });

  it('reporta un problema si el archivo está vacío y nombra ambas variables', () => {
    const problems = mainGuardProblems({}, '');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('DATABASE_URL');
    expect(problems[0]).toContain('DATABASE_URL_UNPOOLED');
  });

  it('acumula los problemas de la shell y del archivo, sin valores', () => {
    const problems = mainGuardProblems({ DATABASE_URL: 'SHELLSECRET' }, '');
    expect(problems).toHaveLength(2);
    expect(problems.join('\n')).not.toContain('SHELLSECRET');
  });

  it('no se deja engañar por un comentario o una variable con nombre parecido', () => {
    const problems = mainGuardProblems({}, '# DATABASE_URL=x\n# DATABASE_URL_UNPOOLED=y\nDATABASE_URL_OTRA=z\n');
    expect(problems).toHaveLength(1);
  });
});

describe('comando main-guard como subproceso', () => {
  let dir: string;
  let completeFile: string;
  let incompleteFile: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'main-guard-'));
    completeFile = join(dir, 'env.main');
    incompleteFile = join(dir, 'env.incompleto');
    writeFileSync(completeFile, FULL_FILE);
    writeFileSync(incompleteFile, 'DATABASE_URL=postgres://u:FILESECRET1@ep-a.neon.tech/db\n');
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Corre el guard con una shell limpia (sin DATABASE_URL* ni DOTENV_CONFIG_*) más `extra`. */
  function runGuard(file: string, extra: Record<string, string> = {}) {
    const clean = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !/^(DATABASE_URL|DOTENV_CONFIG_)/.test(name)),
    );
    return spawnSync(process.execPath, ['--import', 'tsx', 'src/db/main-guard.ts', file], {
      cwd: process.cwd(),
      env: { ...clean, ...extra },
      encoding: 'utf8',
      timeout: 60_000,
    });
  }

  it('sale con 0 y sin mensajes con el archivo completo y la shell limpia', () => {
    const result = runGuard(completeFile);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('sale con 1 si el entorno del subproceso trae DATABASE_URL_UNPOOLED, sin imprimir su valor', () => {
    const result = runGuard(completeFile, { DATABASE_URL_UNPOOLED: 'postgres://u:SHELLSECRET@x/db' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('DATABASE_URL_UNPOOLED');
    expect(result.stderr + result.stdout).not.toContain('SHELLSECRET');
  });

  it('sale con 1 si el archivo no existe', () => {
    const result = runGuard(join(dir, 'no-existe'));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('.env.main');
  });

  it('sale con 1 si al archivo le falta una variable, sin imprimir valores', () => {
    const result = runGuard(incompleteFile);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('DATABASE_URL_UNPOOLED');
    expect(result.stderr + result.stdout).not.toContain('FILESECRET1');
  });
});
