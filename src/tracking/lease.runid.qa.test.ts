// Bordes de B1 (TB-38) con PGlite: el turno está atado al runId. renewLease sobre una corrida cerrada, acquireLease con el runId de otra
// corrida y releaseLease con un runId equivocado no tocan la corrida abierta. El vencimiento se simula moviendo lease_until. Sin red ni Neon.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../tests/helpers/db.js';
import { acquireLease, closeRun, openOrResumeRun, releaseLease, renewLease, type StoreDeps } from './store.js';

let t: TestDb;
let deps: StoreDeps;
const START = new Date('2026-01-01T00:00:00Z');
const A = { holder: 'inst-A', host: 'maquina-A', ttlMs: 7_200_000 };
const B = { holder: 'inst-B', host: 'maquina-B', ttlMs: 7_200_000 };
const baseRun = { mode: 'paper', configHash: 'h1', config: { capital: 50 }, startedAt: START } as const;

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

interface Row {
  id: number;
  lease_holder: string | null;
  lease_until: Date | null;
  ended_at: Date | null;
}
const rows = async (): Promise<Row[]> =>
  (await t.client.query<Row>('select id::int as id, lease_holder, lease_until, ended_at from runs order by id')).rows;

/** Corrida 1 cerrada (con el turno de A) y corrida 2 abierta con el turno de B. */
async function closedThenOpen(): Promise<{ closedId: number; openId: number }> {
  const first = await openOrResumeRun(deps, { ...baseRun, lease: A });
  await closeRun(deps, first.run.id, new Date());
  const second = await openOrResumeRun(deps, { ...baseRun, lease: B });
  return { closedId: first.run.id, openId: second.run.id };
}

describe('B1: el turno está atado a la corrida', () => {
  it('renewLease sobre una corrida cerrada devuelve false y no toca la abierta', async () => {
    const { closedId, openId } = await closedThenOpen();
    const before = (await rows()).find((r) => r.id === openId);
    expect(await renewLease(deps, closedId, A)).toBe(false);
    expect(await renewLease(deps, closedId, B)).toBe(false);
    expect((await rows()).find((r) => r.id === openId)).toEqual(before);
  });

  it('renewLease de una corrida que no existe devuelve false', async () => {
    await openOrResumeRun(deps, { ...baseRun, lease: A });
    expect(await renewLease(deps, 999, A)).toBe(false);
  });

  it('acquireLease con el runId de otra corrida (cerrada) devuelve no_open_run, aun con take-over, y no toca la actual', async () => {
    const { closedId, openId } = await closedThenOpen();
    const before = (await rows()).find((r) => r.id === openId);
    expect(await acquireLease(deps, closedId, { ...A, takeOver: true })).toEqual({ kind: 'no_open_run' });
    expect(await acquireLease(deps, closedId, { ...A, takeOver: false })).toEqual({ kind: 'no_open_run' });
    expect((await rows()).find((r) => r.id === openId)).toEqual(before);
    expect((await rows()).find((r) => r.id === closedId)?.lease_holder).toBe('inst-A'); // la cerrada queda como estaba
  });

  it('acquireLease con un turno vencido en la abierta no se aplica a otro runId', async () => {
    const { closedId, openId } = await closedThenOpen();
    await t.client.exec("update runs set lease_until = now() - interval '1 second' where ended_at is null");
    expect((await acquireLease(deps, closedId, { ...A, takeOver: false })).kind).toBe('no_open_run');
    expect((await rows()).find((r) => r.id === openId)?.lease_holder).toBe('inst-B');
    expect((await acquireLease(deps, openId, { ...A, takeOver: false })).kind).toBe('acquired');
  });

  it('releaseLease con un runId equivocado no libera, aunque el holder sea el dueño', async () => {
    const { closedId, openId } = await closedThenOpen();
    expect(await releaseLease(deps, closedId, 'inst-B')).toBe(false);
    expect(await releaseLease(deps, 999, 'inst-B')).toBe(false);
    expect((await rows()).find((r) => r.id === openId)?.lease_holder).toBe('inst-B');
    expect(await releaseLease(deps, openId, 'inst-B')).toBe(true);
  });

  it('releaseLease sobre una corrida cerrada devuelve false y no borra su turno', async () => {
    const { closedId } = await closedThenOpen();
    expect(await releaseLease(deps, closedId, 'inst-A')).toBe(false);
    expect((await rows()).find((r) => r.id === closedId)?.lease_holder).toBe('inst-A');
  });
});
