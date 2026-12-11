// Prueba src/index.ts real como proceso hijo, sin base ni red: con un entorno inválido tiene que mostrar el error en stderr y terminar en 1
// (comprueba que index.ts conecta printError y exit con runMain). La señal con el bot vivo se prueba en index-signals.test.ts.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');

function runEntry(extraEnv: Record<string, string>) {
  const env: Record<string, string> = { ...extraEnv };
  for (const name of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return spawnSync(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
}

describe('src/index.ts como proceso', () => {
  it('sin DATABASE_URL muestra el error y termina en 1 sin arrancar', () => {
    const result = runEntry({});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('DATABASE_URL');
    expect(result.stdout).not.toContain('market_ready');
  }, 40_000);

  it('con un flag desconocido termina en 1 antes de tocar la base', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/index.ts', '--no-existe'], {
      cwd: root,
      env: { PATH: process.env.PATH ?? '', DATABASE_URL: 'postgres://u:p@127.0.0.1:1/db' },
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).not.toBe('');
  }, 40_000);
});
