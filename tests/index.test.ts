// Prueba src/index.ts como subproceso, solo los casos que terminan en 1 antes de conectar a Binance.
// Los de entorno válido (que conectan) están en tests/app.test.ts con el adaptador falso.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const tsxCli = resolve(root, 'node_modules/tsx/dist/cli.mjs');

function run(env: Record<string, string>, nodeArgs: string[] = []) {
  // Entorno explícito: no hereda el del padre ni lee .env.
  const base: Record<string, string> = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    const value = process.env[key];
    if (value !== undefined) base[key] = value;
  }
  return spawnSync(process.execPath, [...nodeArgs, tsxCli, 'src/index.ts'], {
    cwd: root,
    env: { ...base, ...env },
    encoding: 'utf8',
    timeout: 30_000,
  });
}

describe('src/index.ts', () => {
  it('sin DATABASE_URL termina en 1 y nombra la variable', () => {
    const result = run({});
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/DATABASE_URL/);
    expect(result.stdout.trim()).toBe('');
  });

  it('con --env-file-if-exists lee el archivo: su LOG_LEVEL inválido hace fallar el arranque y nombra la variable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-env-'));
    try {
      const file = join(dir, 'test.env');
      writeFileSync(file, 'DATABASE_URL=postgres://u:p@127.0.0.1:5432/db\nLOG_LEVEL=verbose\n');
      const result = run({}, [`--env-file-if-exists=${file}`]);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/LOG_LEVEL/);
      expect(result.stderr).not.toMatch(/DATABASE_URL/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('con --env-file-if-exists y el archivo inexistente sigue y falla por DATABASE_URL', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-env-'));
    try {
      const result = run({}, [`--env-file-if-exists=${join(dir, 'no-existe.env')}`]);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/DATABASE_URL/);
      expect(result.stderr).not.toMatch(/ENOENT|no such file/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('con LOG_LEVEL inválido termina en 1 y nombra la variable', () => {
    const result = run({
      DATABASE_URL: 'postgres://trading:trading@localhost:5432/trading_bot',
      LOG_LEVEL: 'verbose',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/LOG_LEVEL/);
  });
});
