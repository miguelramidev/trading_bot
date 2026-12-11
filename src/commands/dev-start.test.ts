// Prueba las piezas del arranque del modo papel (TB-38) sin base: foto y hash de la configuración, withDbWait (reintentos con espera
// creciente) y confirmTakeOver (pregunta en la terminal). `sleep`, `logger` y la entrada son falsos: sin esperas reales ni red.
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { defaultPaperConfig, type PaperConfig } from '../config/paper.js';
import { buildPaperRun } from '../tracking/paper-runner.js';
import type { PaperRun } from '../tracking/replay.js';
import { canonicalJson, configHashOf, confirmTakeOver, paperConfigSnapshot, withDbWait } from './dev-start.js';

const T0 = Date.UTC(2026, 0, 1);
const SYMBOLS = ['SOLUSDT', 'XRPUSDT'] as const;
const baseRun = (): PaperRun => buildPaperRun(T0, SYMBOLS);
const hashOf = (run: PaperRun, paper: PaperConfig = defaultPaperConfig): string => configHashOf(paperConfigSnapshot(run, paper));

describe('hash de la configuración', () => {
  it('es un sha256 en hex y es el mismo para la misma configuración', () => {
    expect(hashOf(baseRun())).toMatch(/^[0-9a-f]{64}$/);
    expect(hashOf(baseRun())).toBe(hashOf(baseRun()));
  });

  it('no cambia con el orden de las claves, en ningún nivel', () => {
    expect(canonicalJson({ b: 1, a: { d: [{ y: 1, x: 2 }], c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: [{ x: 2, y: 1 }] }, b: 1 }));
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    const run = baseRun();
    const reordered = { ...run, configs: { risk: run.configs.risk, dca: run.configs.dca, grid: run.configs.grid } } as PaperRun;
    expect(hashOf(reordered)).toBe(hashOf(run));
  });

  it('no cambia con el inicio de la corrida', () => {
    expect(hashOf(buildPaperRun(T0 + 5 * 3_600_000, SYMBOLS))).toBe(hashOf(baseRun()));
    expect(paperConfigSnapshot(baseRun(), defaultPaperConfig)).not.toHaveProperty('startedAt');
  });

  it('no cambia con leaseTtlMs, replayWarnMs ni los tiempos de arranque', () => {
    const other = { ...defaultPaperConfig, leaseTtlMs: 60_000, replayWarnMs: 1, dbStartRetries: 1, closeBarrierMs: 1 };
    expect(hashOf(baseRun(), other)).toBe(hashOf(baseRun()));
  });

  it('cambia con un parámetro de DCA', () => {
    const run = baseRun();
    const changed = { ...run, configs: { ...run.configs, dca: { ...run.configs.dca, takeProfitPct: 0.01 } } };
    expect(hashOf(changed)).not.toBe(hashOf(run));
  });

  it('cambia con un parámetro de riesgo', () => {
    const run = baseRun();
    const changed = { ...run, configs: { ...run.configs, risk: { ...run.configs.risk, riskPerTrade: 0.01 } } };
    expect(hashOf(changed)).not.toBe(hashOf(run));
  });

  it('cambia con lateAfterMs', () => {
    expect(hashOf(baseRun(), { ...defaultPaperConfig, lateAfterMs: defaultPaperConfig.lateAfterMs + 1 })).not.toBe(hashOf(baseRun()));
  });

  it('cambia con capitalMode', () => {
    // `capitalMode` hoy solo admite 'fixed': se fuerza otro valor para comprobar que entra en la foto.
    const other = { ...defaultPaperConfig, capitalMode: 'ladder' } as unknown as PaperConfig;
    expect(hashOf(baseRun(), other)).not.toBe(hashOf(baseRun()));
  });

  it('cambia con la lista de pares (otro par, menos pares y otro orden)', () => {
    const original = hashOf(baseRun());
    expect(hashOf(buildPaperRun(T0, ['SOLUSDT', 'BTCUSDT']))).not.toBe(original);
    expect(hashOf(buildPaperRun(T0, ['SOLUSDT']))).not.toBe(original);
    expect(hashOf(buildPaperRun(T0, ['XRPUSDT', 'SOLUSDT']))).not.toBe(original);
  });

  it('cambia con el capital fijo y con los costos', () => {
    const run = baseRun();
    expect(hashOf({ ...run, account: { ...run.account, fixedCapital: run.account.fixedCapital + 1 } })).not.toBe(hashOf(run));
    expect(hashOf({ ...run, costs: { ...run.costs, takerFeeRate: run.costs.takerFeeRate * 2 } })).not.toBe(hashOf(run));
  });

  it('la foto sobrevive un viaje por JSON con el mismo hash', () => {
    const snapshot = paperConfigSnapshot(baseRun(), defaultPaperConfig);
    const trip = JSON.parse(JSON.stringify(snapshot)) as unknown;
    expect(trip).toEqual(snapshot);
    expect(configHashOf(trip)).toBe(configHashOf(snapshot));
  });

  it('la foto lleva pares, estrategias, capitalMode y lateAfterMs', () => {
    const snapshot = paperConfigSnapshot(baseRun(), defaultPaperConfig) as Record<string, unknown>;
    expect(snapshot.symbols).toEqual(['SOLUSDT', 'XRPUSDT']);
    expect(snapshot.strategies).toEqual(['dca']);
    expect(snapshot.paper).toEqual({ capitalMode: 'fixed', lateAfterMs: 120_000 });
  });
});

describe('withDbWait', () => {
  const makeDeps = (overrides: Partial<PaperConfig> = {}) => ({
    logger: { info: vi.fn(), warn: vi.fn() },
    config: { dbStartRetries: 8, dbStartBaseDelayMs: 2_000, dbStartMaxDelayMs: 60_000, ...overrides },
    sleep: vi.fn((ms: number) => Promise.resolve(ms).then(() => undefined)),
  });
  const dbError = (code: string): Error => Object.assign(new Error(code), { code });

  it('si la acción anda a la primera no espera ni loguea', async () => {
    const deps = makeDeps();
    expect(await withDbWait(() => Promise.resolve('ok'), deps)).toBe('ok');
    expect(deps.sleep).not.toHaveBeenCalled();
    expect(deps.logger.warn).not.toHaveBeenCalled();
  });

  it('con ECONNREFUSED reintenta y devuelve el resultado cuando la base responde, con un log por intento', async () => {
    const deps = makeDeps();
    const action = vi.fn().mockRejectedValueOnce(dbError('ECONNREFUSED')).mockRejectedValueOnce(dbError('CONNECT_TIMEOUT')).mockResolvedValue('listo');
    expect(await withDbWait(action, deps)).toBe('listo');
    expect(action).toHaveBeenCalledTimes(3);
    expect(deps.sleep.mock.calls).toEqual([[2_000], [4_000]]);
    expect(deps.logger.warn.mock.calls).toEqual([
      [{ attempt: 1, maxAttempts: 8, retryInMs: 2_000 }, 'paper_waiting_db'],
      [{ attempt: 2, maxAttempts: 8, retryInMs: 4_000 }, 'paper_waiting_db'],
    ]);
  });

  it('reconoce el código dentro de cause (como lo envuelve Drizzle)', async () => {
    const deps = makeDeps();
    const wrapped = new Error('Failed query', { cause: dbError('ECONNREFUSED') });
    const action = vi.fn().mockRejectedValueOnce(wrapped).mockResolvedValue(1);
    expect(await withDbWait(action, deps)).toBe(1);
  });

  it('las esperas se duplican hasta el tope y ahí se quedan', async () => {
    const deps = makeDeps();
    const action = vi.fn((): Promise<never> => Promise.reject(dbError('ECONNREFUSED')));
    await expect(withDbWait(action, deps)).rejects.toThrow('ECONNREFUSED');
    expect(deps.sleep.mock.calls.map(([ms]) => ms)).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
  });

  it('agota los reintentos (n reintentos = n + 1 intentos) y tira el último error', async () => {
    const deps = makeDeps({ dbStartRetries: 3 });
    let call = 0;
    const action = vi.fn(() => Promise.reject(Object.assign(new Error(`falla ${++call}`), { code: 'ECONNREFUSED' })));
    await expect(withDbWait(action, deps)).rejects.toThrow('falla 4');
    expect(action).toHaveBeenCalledTimes(4);
    expect(deps.sleep).toHaveBeenCalledTimes(3);
    expect(deps.logger.warn).toHaveBeenCalledTimes(3);
  });

  it('un error de cuota (53000) no se reintenta', async () => {
    const deps = makeDeps();
    const action = vi.fn(() => Promise.reject(dbError('53000')));
    await expect(withDbWait(action, deps)).rejects.toThrow('53000');
    expect(action).toHaveBeenCalledTimes(1);
    expect(deps.sleep).not.toHaveBeenCalled();
  });

  it('un error de credenciales (28P01) o de otro tipo no se reintenta', async () => {
    for (const error of [dbError('28P01'), new Error('sin código')]) {
      const deps = makeDeps();
      const action = vi.fn(() => Promise.reject(error));
      await expect(withDbWait(action, deps)).rejects.toBe(error);
      expect(action).toHaveBeenCalledTimes(1);
      expect(deps.sleep).not.toHaveBeenCalled();
    }
  });
});

describe('confirmTakeOver', () => {
  const UNTIL = new Date('2026-01-01T15:00:00Z');

  function ask(answer: string | null, tty = true) {
    const input = Object.assign(new PassThrough(), { isTTY: tty });
    const output = new PassThrough();
    let printed = '';
    output.on('data', (chunk: Buffer) => (printed += chunk.toString()));
    const result = confirmTakeOver('maquina-A', UNTIL, { input, output });
    if (answer !== null) input.write(`${answer}\n`);
    return { result, printed: () => printed };
  }

  it('sin terminal tira un error que explica qué hacer, sin preguntar', async () => {
    const { result, printed } = ask(null, false);
    await expect(result).rejects.toThrow(/terminal interactiva/);
    expect(printed()).toBe('');
  });

  it('una entrada sin la marca isTTY tampoco sirve', async () => {
    const input = new PassThrough();
    await expect(confirmTakeOver('h', UNTIL, { input, output: new PassThrough() })).rejects.toThrow(/terminal/);
  });

  it('pregunta con el host y la hora en America/Asuncion', async () => {
    const { result, printed } = ask('s');
    await result;
    expect(printed()).toContain('maquina-A');
    expect(printed()).toContain('America/Asuncion');
    expect(printed()).toMatch(/\(s\/N\)/);
  });

  it.each(['s', 'S', 'si', 'SI', 'sí', 'Sí', '  s  '])('confirma con %j', async (answer) => {
    expect(await ask(answer).result).toBe(true);
  });

  it.each(['', 'n', 'N', 'no', 'y', 'yes', 'tal vez', 'ss', 'sii'])('no confirma con %j', async (answer) => {
    expect(await ask(answer).result).toBe(false);
  });
});
