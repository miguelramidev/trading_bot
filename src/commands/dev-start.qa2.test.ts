// Pruebas de QA de TB-38 (segunda vuelta): M3 (Ctrl+C en la pregunta de --take-over rechaza con "Cancelado") e I2 (cambiar historyCandles o
// habilitar breakout cambia el hash y la retoma da config_changed). La base es PGlite; la entrada de la terminal es falsa. Sin red ni Neon.
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { defaultBreakoutConfig } from '../config/breakout.js';
import { defaultPaperConfig } from '../config/paper.js';
import { PaperStartError, startPaperRun } from '../tracking/lease.js';
import { buildPaperRun } from '../tracking/paper-runner.js';
import type { PaperRun } from '../tracking/replay.js';
import { bindStore, type StoreDeps } from '../tracking/store.js';
import { createTestDb, type TestDb } from '../../tests/helpers/db.js';
import { configHashOf, confirmTakeOver, paperConfigSnapshot } from './dev-start.js';

const T0 = Date.UTC(2026, 0, 1);
const base = (): PaperRun => buildPaperRun(T0, ['SOLUSDT']);
const hashOf = (run: PaperRun): string => configHashOf(paperConfigSnapshot(run, defaultPaperConfig));

describe('confirmTakeOver: Ctrl+C (M3)', () => {
  it('un SIGINT del readline rechaza la pregunta con "Cancelado" y no confirma', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => input });
    const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
    const result = confirmTakeOver('maquina-A', new Date('2026-01-01T15:00:00Z'), { input, output });
    input.write('\x03'); // Ctrl+C en una terminal real
    await expect(result).rejects.toThrow(/Cancelado/);
  });

  it('el mensaje dice que no se tomó el turno', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => input });
    const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
    const result = confirmTakeOver('h', new Date('2026-01-01T15:00:00Z'), { input, output });
    input.write('\x03');
    await expect(result).rejects.toThrow('Cancelado: no se tomó el turno.');
  });
});

describe('la configuración que decide incluye historyCandles y breakout (I2)', () => {
  it('buildPaperRun trae historyCandles y, con breakout archivado, no trae configs.breakout', () => {
    const run = base();
    expect(run.historyCandles).toBe(1000);
    expect(run.configs).not.toHaveProperty('breakout');
  });

  it('cambiar historyCandles cambia el hash', () => {
    expect(hashOf({ ...base(), historyCandles: 500 })).not.toBe(hashOf(base()));
  });

  it('quitar historyCandles (corrida de antes de TB-38) también cambia el hash', () => {
    const without: PaperRun = { ...base(), historyCandles: undefined };
    expect(hashOf(without)).not.toBe(hashOf(base()));
  });

  it('habilitar breakout (estrategia y config) cambia el hash', () => {
    const run = base();
    const withBreakout: PaperRun = {
      ...run,
      strategies: [...run.strategies, 'breakout'],
      configs: { ...run.configs, breakout: defaultBreakoutConfig },
    };
    expect(hashOf(withBreakout)).not.toBe(hashOf(run));
  });

  it('un parámetro del breakout cambia el hash', () => {
    const run = base();
    const mk = (cfg: typeof defaultBreakoutConfig): PaperRun => ({ ...run, strategies: [...run.strategies, 'breakout'], configs: { ...run.configs, breakout: cfg } });
    expect(hashOf(mk({ ...defaultBreakoutConfig, timeframe: '4h' }))).not.toBe(hashOf(mk({ ...defaultBreakoutConfig, timeframe: '1d' })));
  });
});

describe('retomar tras cambiar historyCandles o habilitar breakout da config_changed (I2)', () => {
  let t: TestDb;
  let deps: StoreDeps;
  beforeAll(async () => {
    t = await createTestDb();
    deps = { db: t.db, run: (op) => op() };
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await t.client.exec('TRUNCATE runs, signals, decisions, outcomes RESTART IDENTITY CASCADE');
  });

  const lease = { holder: 'inst-A', host: 'host-A', ttlMs: defaultPaperConfig.leaseTtlMs };
  const startWith = (run: PaperRun) => {
    const config = paperConfigSnapshot(run, defaultPaperConfig);
    return startPaperRun(bindStore(deps), { lease, takeOver: false, configHash: configHashOf(config), config, startedAt: T0 });
  };

  it('historyCandles distinto: config_changed nombrando historyCandles', async () => {
    await startWith(base());
    const error = await startWith({ ...base(), historyCandles: 500 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaperStartError);
    expect((error as PaperStartError).code).toBe('config_changed');
    expect((error as Error).message).toContain('historyCandles');
    expect((error as Error).message).toContain('--new-run');
  });

  it('breakout habilitado: config_changed nombrando configs.breakout', async () => {
    await startWith(base());
    const run = base();
    const error = await startWith({ ...run, strategies: [...run.strategies, 'breakout'], configs: { ...run.configs, breakout: defaultBreakoutConfig } }).catch(
      (e: unknown) => e,
    );
    expect((error as PaperStartError).code).toBe('config_changed');
    expect((error as Error).message).toContain('configs.breakout');
  });

  it('la misma configuración se retoma sin error', async () => {
    const first = await startWith(base());
    const again = await startWith(base());
    expect(again.resumed).toBe(true);
    expect(again.run.id).toBe(first.run.id);
  });
});
