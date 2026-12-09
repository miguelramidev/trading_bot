// Prueba src/index.ts como subproceso con un adaptador falso (sin red): con SIGINT o SIGTERM cierra el websocket y
// sale en 0; si el arranque del mercado falla, sale en 1 con el motivo en stderr.
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const register = resolve(import.meta.dirname, 'helpers/fake-binance-register.ts');

const children: { kill(signal: NodeJS.Signals): boolean }[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
});

function launch(extraEnv: Record<string, string> = {}) {
  // Entorno explícito: no hereda el del padre ni lee .env.
  const env: Record<string, string> = { DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/db', ...extraEnv };
  for (const name of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  const child = spawn(process.execPath, ['--import', 'tsx', '--import', register, 'src/index.ts'], { cwd: root, env });
  children.push(child);
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => {
    child.on('exit', (code, signal) => done({ code, signal }));
  });
  const waitFor = (text: string, ms = 20_000) =>
    new Promise<void>((done, fail) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (stdout.includes(text)) {
          clearInterval(timer);
          done();
        } else if (Date.now() - started > ms) {
          clearInterval(timer);
          child.kill('SIGKILL');
          fail(new Error(`no apareció "${text}". stdout: ${stdout} stderr: ${stderr}`));
        }
      }, 50);
    });
  return { child, exited, waitFor, out: () => stdout, err: () => stderr };
}

describe('src/index.ts con adaptador falso', () => {
  it.each(['SIGINT', 'SIGTERM'] as const)('con %s cierra el websocket y termina en 0', async (signal) => {
    const proc = launch();
    await proc.waitFor('"msg":"market_ready"');
    expect(proc.child.kill(signal)).toBe(true);
    const { code, signal: killedBy } = await proc.exited;
    expect(killedBy).toBeNull();
    expect(code).toBe(0);
    expect(proc.out()).toContain(`"signal":"${signal}"`);
    expect(proc.out()).toContain('"msg":"shutdown"');
    expect(proc.out()).toContain('FAKE_WS_CLOSED');
    expect(proc.err()).toBe('');
  }, 40_000);

  it('si todos los /time fallan arranca igual con offset 0, avisa clock_sync_failed y no sale con 1', async () => {
    const proc = launch({ FAKE_BINANCE_TIME_FAIL: '1' });
    await proc.waitFor('"msg":"market_ready"');
    expect(proc.out()).toContain('"msg":"clock_sync_failed"');
    expect(proc.out()).toContain('"clockOffsetMs":0');
    expect(proc.out()).not.toContain('"msg":"market_start_failed"');
    expect(proc.child.kill('SIGTERM')).toBe(true);
    const { code } = await proc.exited;
    expect(code).toBe(0);
    expect(proc.err()).toBe('');
  }, 40_000);

  it('si el arranque del mercado falla termina en 1, registra market_start_failed y no deja el websocket abierto', async () => {
    const proc = launch({ FAKE_BINANCE_FAIL: '1' });
    const { code } = await proc.exited;
    expect(code).toBe(1);
    expect(proc.out()).toContain('"msg":"market_start_failed"');
    expect(proc.out()).toContain('FAKE_WS_CLOSED');
    expect(proc.err()).toContain('fallo de prueba del REST');
    expect(proc.out()).not.toContain('"msg":"market_ready"');
  }, 40_000);
});
