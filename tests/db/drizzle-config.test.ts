// Prueba drizzle.config.ts como lo corre db:migrate (sin cargar ningún .env): una URL directa insegura o ausente falla antes de conectar, nombra la variable y no imprime la contraseña.
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/** Corre `drizzle-kit migrate` con un entorno controlado: sin DATABASE_URL* heredadas. */
function runMigrate(extra: Record<string, string>) {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(DATABASE_URL|DOTENV_CONFIG_)/.test(name)),
  );
  return spawnSync(process.execPath, ['./node_modules/drizzle-kit/bin.cjs', 'migrate'], {
    cwd: process.cwd(),
    // DOTENV_CONFIG_PATH a un archivo inexistente: drizzle-kit carga dotenv/config y, sin esto, releería el .env real (y migraría contra Neon).
    env: { ...clean, DOTENV_CONFIG_PATH: '/nonexistent/.env', ...extra },
    encoding: 'utf8',
    timeout: 60_000,
  });
}

describe('drizzle.config.ts', () => {
  it('con sslmode=require en un host remoto falla antes de conectar, nombra la variable y no imprime la contraseña', () => {
    const result = runMigrate({
      DATABASE_URL_UNPOOLED: 'postgres://u:SUPERSECRET@ep-x.sa-east-1.aws.neon.tech/neondb?sslmode=require',
    });
    const output = result.stdout + result.stderr;
    expect(result.status).not.toBe(0);
    expect(output).toContain('DATABASE_URL_UNPOOLED inválida');
    expect(output).toContain('verify-full');
    expect(output).not.toContain('SUPERSECRET');
    expect(output).not.toContain('db:migrate: host');
  });

  it('con un host escondido en el parámetro host también falla sin imprimir la contraseña', () => {
    const result = runMigrate({
      DATABASE_URL_UNPOOLED: 'postgres://u:SUPERSECRET@localhost/neondb?host=ep-x.neon.tech',
    });
    const output = result.stdout + result.stderr;
    expect(result.status).not.toBe(0);
    expect(output).toContain('DATABASE_URL_UNPOOLED inválida');
    expect(output).not.toContain('SUPERSECRET');
  });

  it('sin DATABASE_URL_UNPOOLED falla nombrando la variable', () => {
    const result = runMigrate({});
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('DATABASE_URL_UNPOOLED');
  });
});
