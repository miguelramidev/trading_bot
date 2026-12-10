// Pruebas de integridad del registro del modo papel (TB-14) que completan schema.test.ts: migración repetida,
// claves foráneas, resultados y tipos. Solo PGlite en memoria.
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../tests/helpers/db.js';
import { DEFAULT_MIGRATIONS_DIR } from './client.js';
import * as schema from './schema.js';
import { decisions, outcomes, runs, signals } from './schema.js';

let t: TestDb;
const T = new Date('2026-01-01T01:00:00Z');

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await t.client.exec('TRUNCATE runs, signals, decisions, outcomes RESTART IDENTITY CASCADE');
});

async function newRun(mode = 'paper') {
  const [run] = await t.db
    .insert(runs)
    .values({ mode, startedAt: T, configHash: 'h', config: {} })
    .returning();
  return run!;
}

async function newSignal(runId: number, overrides: Partial<typeof signals.$inferInsert> = {}) {
  const [s] = await t.db
    .insert(signals)
    .values({
      runId,
      symbol: 'BTCUSDT',
      strategy: 'dca',
      decidedAt: T,
      status: 'approved',
      regime: 'tendencia_alcista',
      dailyTrend: 'alcista',
      decisionPrice: 100,
      ...overrides,
    })
    .returning();
  return s!;
}

describe('migración repetida', () => {
  it('aplicar las migraciones por segunda vez no falla ni duplica tablas', async () => {
    const client = new PGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: DEFAULT_MIGRATIONS_DIR });
    await expect(migrate(db, { migrationsFolder: DEFAULT_MIGRATIONS_DIR })).resolves.not.toThrow();
    const res = await client.query<{ n: number }>(
      `select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_name in ('runs','signals','decisions','outcomes')`,
    );
    expect(res.rows[0]!.n).toBe(4);
    await client.close();
  });
});

describe('signals: rechazadas', () => {
  it('rechaza una rechazada con código pero sin motivo, y una con motivo pero sin código', async () => {
    const run = await newRun();
    await expect(newSignal(run.id, { status: 'strategy_rejected', rejectCode: 'x' })).rejects.toThrow();
    await expect(newSignal(run.id, { status: 'risk_rejected', rejectReason: 'motivo' })).rejects.toThrow();
    // skipped_gap va sin código ni motivo (contrato de reconcile): con alguno de los dos, falla.
    await expect(newSignal(run.id, { status: 'skipped_gap', rejectReason: 'hueco' })).rejects.toThrow();
  });

  it('rechaza decision_price negativo', async () => {
    const run = await newRun();
    await expect(newSignal(run.id, { decisionPrice: -1 })).rejects.toThrow();
  });
});

describe('outcomes', () => {
  it('un closed sin cada uno de los campos obligatorios falla, y completo pasa', async () => {
    const run = await newRun();
    const signal = await newSignal(run.id);
    const full = {
      signalId: signal.id,
      status: 'closed',
      source: 'declared',
      openedAt: T,
      entryPrice: 100,
      closedAt: new Date('2026-01-02T00:00:00Z'),
      exitReason: 'stop',
      exitPrice: 95,
      netPnlUsdt: -0.5,
      grossPnlUsdt: -0.4,
      feesUsdt: 0.1,
      fundingUsdt: 0,
      riskUsdt: 1,
      capitalAtOpen: 50,
    };
    for (const field of ['openedAt', 'entryPrice', 'closedAt', 'exitReason', 'exitPrice', 'netPnlUsdt', 'grossPnlUsdt', 'feesUsdt', 'fundingUsdt', 'riskUsdt', 'capitalAtOpen'] as const) {
      await expect(t.db.insert(outcomes).values({ ...full, [field]: null }), field).rejects.toThrow();
    }
    await expect(t.db.insert(outcomes).values({ signalId: signal.id, status: 'closed', source: 'simulated' })).rejects.toThrow();
    await expect(t.db.insert(outcomes).values(full)).resolves.toBeDefined();
  });

  it('not_opened con todos los campos vacíos pasa y los guarda vacíos', async () => {
    const run = await newRun();
    const signal = await newSignal(run.id);
    await t.db.insert(outcomes).values({ signalId: signal.id, status: 'not_opened', source: 'simulated' });
    const [row] = await t.db.select().from(outcomes).where(eq(outcomes.signalId, signal.id));
    expect(row).toMatchObject({ status: 'not_opened', openedAt: null, entryPrice: null, netPnlUsdt: null, exitReason: null });
  });

  it('un segundo outcome para la misma señal no entra, aunque cambie el contenido', async () => {
    const run = await newRun();
    const signal = await newSignal(run.id);
    await t.db.insert(outcomes).values({ signalId: signal.id, status: 'not_opened', source: 'simulated' });
    await expect(
      t.db.insert(outcomes).values({ signalId: signal.id, status: 'not_opened', source: 'declared' }),
    ).rejects.toThrow();
    const rows = await t.db.select().from(outcomes);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.source).toBe('simulated');
  });
});

describe('claves foráneas', () => {
  it('no se puede borrar una señal con resultado', async () => {
    const run = await newRun();
    const signal = await newSignal(run.id);
    await t.db.insert(outcomes).values({ signalId: signal.id, status: 'not_opened', source: 'simulated' });
    await expect(t.db.delete(signals).where(eq(signals.id, signal.id))).rejects.toThrow();
    expect(await t.db.select().from(signals)).toHaveLength(1);
  });

  it('no se puede borrar una señal con decisiones', async () => {
    const run = await newRun();
    const signal = await newSignal(run.id);
    await t.db.insert(decisions).values({ signalId: signal.id, kind: 'taken', markedAt: T, telegramUpdateId: 1 });
    await expect(t.db.delete(signals).where(eq(signals.id, signal.id))).rejects.toThrow();
    expect(await t.db.select().from(decisions)).toHaveLength(1);
  });

  it('no se puede borrar una corrida con señales', async () => {
    const run = await newRun();
    await newSignal(run.id);
    await expect(t.db.delete(runs).where(eq(runs.id, run.id))).rejects.toThrow();
  });

  it('rechaza señal, decisión y resultado que apuntan a algo que no existe', async () => {
    await expect(newSignal(424242)).rejects.toThrow();
    await expect(
      t.db.insert(decisions).values({ signalId: 424242, kind: 'taken', markedAt: T, telegramUpdateId: 9 }),
    ).rejects.toThrow();
    await expect(
      t.db.insert(outcomes).values({ signalId: 424242, status: 'not_opened', source: 'simulated' }),
    ).rejects.toThrow();
  });
});

describe('tipos', () => {
  it('los numeric vuelven como number con decimales exactos', async () => {
    const run = await newRun();
    const signal = await newSignal(run.id, { decisionPrice: 0.00012345, maxLossUsdt: 123456.78 });
    const [row] = await t.db.select().from(signals).where(eq(signals.id, signal.id));
    expect(typeof row!.decisionPrice).toBe('number');
    expect(row!.decisionPrice).toBe(0.00012345);
    expect(row!.maxLossUsdt).toBe(123456.78);
  });

  it('las fechas vuelven como el mismo instante UTC', async () => {
    const run = await newRun();
    const when = new Date('2026-03-15T23:59:59.123Z');
    const signal = await newSignal(run.id, { decidedAt: when });
    const [row] = await t.db.select().from(signals).where(eq(signals.id, signal.id));
    expect(row!.decidedAt).toBeInstanceOf(Date);
    expect(row!.decidedAt.toISOString()).toBe('2026-03-15T23:59:59.123Z');
  });

  it('guarda texto con acentos, eñes y emojis en el motivo de rechazo', async () => {
    const run = await newRun();
    const reason = 'Señal rechazada: niño año ñandú 🚫';
    const signal = await newSignal(run.id, { status: 'risk_rejected', rejectCode: 'risk:x', rejectReason: reason });
    const [row] = await t.db.select().from(signals).where(eq(signals.id, signal.id));
    expect(row!.rejectReason).toBe(reason);
  });
});
