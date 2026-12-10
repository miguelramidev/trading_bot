// Tests del turno de la corrida (TB-38) con PGlite: acquireLease (libre, vivo de otro, vencido, propio, take-over, sin corrida),
// openOrResumeRun con turno, renewLease, releaseLease, startPaperRun (nueva, retomada, lease_held, config_changed) y changedConfigPaths.
// El vencimiento se simula moviendo lease_until al pasado (el reloj es el de Postgres). Sin red ni base real.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../tests/helpers/db.js';
import { changedConfigPaths, PaperStartError, startPaperRun } from './lease.js';
import { acquireLease, bindStore, closeRun, openOrResumeRun, releaseLease, renewLease, type StoreDeps } from './store.js';

let t: TestDb;
let deps: StoreDeps;
const START = new Date('2026-01-01T00:00:00Z');
const A = { holder: 'inst-A', host: 'maquina-A', ttlMs: 7_200_000 };
const B = { holder: 'inst-B', host: 'maquina-B', ttlMs: 7_200_000 };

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

const baseRun = { mode: 'paper', configHash: 'h1', config: { capital: 50 }, startedAt: START } as const;

async function leaseRow(): Promise<{ lease_holder: string | null; lease_host: string | null; lease_until: Date | null }> {
  const res = await t.client.query<{ lease_holder: string | null; lease_host: string | null; lease_until: Date | null }>(
    'select lease_holder, lease_host, lease_until from runs where ended_at is null',
  );
  const row = res.rows[0];
  if (row === undefined) throw new Error('sin corrida abierta');
  return row;
}

/** Simula que pasó el tiempo: el turno vence ahora mismo según el reloj de Postgres. */
async function expireLease(): Promise<void> {
  await t.client.exec("update runs set lease_until = now() - interval '1 second' where ended_at is null and lease_until is not null");
}

describe('acquireLease', () => {
  it('sin corrida abierta devuelve no_open_run y no crea nada', async () => {
    expect(await acquireLease(deps, 1, { ...A, takeOver: false })).toEqual({ kind: 'no_open_run' });
    const count = await t.client.query<{ n: number }>('select count(*)::int as n from runs');
    expect(count.rows[0]?.n).toBe(0);
  });

  it('con una corrida sin turno (filas anteriores a TB-38) lo toma', async () => {
    await openOrResumeRun(deps, baseRun);
    const result = await acquireLease(deps, 1, { ...A, takeOver: false });
    expect(result.kind).toBe('acquired');
    const row = await leaseRow();
    expect(row.lease_holder).toBe('inst-A');
    expect(row.lease_host).toBe('maquina-A');
    expect(row.lease_until).not.toBeNull();
  });

  it('el turno vivo de otra máquina no se toma: devuelve held_by con host y hora, y no cambia nada', async () => {
    await openOrResumeRun(deps, { ...baseRun, lease: A });
    const before = await leaseRow();
    const result = await acquireLease(deps, 1, { ...B, takeOver: false });
    expect(result.kind).toBe('held_by');
    if (result.kind !== 'held_by') return;
    expect(result.host).toBe('maquina-A');
    expect(result.until.getTime()).toBe(before.lease_until?.getTime());
    expect(result.until.getTime()).toBeGreaterThan(Date.now());
    expect((await leaseRow()).lease_holder).toBe('inst-A');
  });

  it('un turno vencido de otra máquina se toma', async () => {
    await openOrResumeRun(deps, { ...baseRun, lease: A });
    await expireLease();
    const result = await acquireLease(deps, 1, { ...B, takeOver: false });
    expect(result.kind).toBe('acquired');
    const row = await leaseRow();
    expect(row.lease_holder).toBe('inst-B');
    expect(row.lease_host).toBe('maquina-B');
  });

  it('el turno propio se renueva y alarga el vencimiento', async () => {
    await openOrResumeRun(deps, { ...baseRun, lease: { ...A, ttlMs: 60_000 } });
    const before = await leaseRow();
    const result = await acquireLease(deps, 1, { ...A, takeOver: false });
    expect(result.kind).toBe('acquired');
    const after = await leaseRow();
    expect((after.lease_until as Date).getTime()).toBeGreaterThan((before.lease_until as Date).getTime());
  });

  it('el vencimiento sale del reloj de Postgres: ahora + ttl', async () => {
    await openOrResumeRun(deps, baseRun);
    const dbNow = (await t.client.query<{ n: Date }>('select now() as n')).rows[0]?.n as Date;
    await acquireLease(deps, 1, { ...A, ttlMs: 10 * 60_000, takeOver: false });
    const until = (await leaseRow()).lease_until as Date;
    const diff = until.getTime() - dbNow.getTime();
    expect(diff).toBeGreaterThanOrEqual(10 * 60_000 - 1_000);
    expect(diff).toBeLessThanOrEqual(10 * 60_000 + 5_000);
  });

  it('take-over toma el turno vivo de otra máquina', async () => {
    await openOrResumeRun(deps, { ...baseRun, lease: A });
    const result = await acquireLease(deps, 1, { ...B, takeOver: true });
    expect(result.kind).toBe('acquired');
    expect((await leaseRow()).lease_holder).toBe('inst-B');
  });

  it('no toca una corrida cerrada (take-over incluido)', async () => {
    const opened = await openOrResumeRun(deps, baseRun);
    await closeRun(deps, opened.run.id, new Date());
    expect(await acquireLease(deps, 1, { ...A, takeOver: true })).toEqual({ kind: 'no_open_run' });
  });
});

describe('openOrResumeRun con turno', () => {
  it('una corrida nueva nace con el turno fijado en el mismo insert (pasa el check todos o ninguno)', async () => {
    const result = await openOrResumeRun(deps, { ...baseRun, lease: A });
    expect(result.kind).toBe('opened');
    expect(result.run.leaseHolder).toBe('inst-A');
    expect(result.run.leaseHost).toBe('maquina-A');
    expect(result.run.leaseUntil).toBeInstanceOf(Date);
  });

  it('sin turno la corrida nace sin los tres campos', async () => {
    const result = await openOrResumeRun(deps, baseRun);
    expect([result.run.leaseHolder, result.run.leaseHost, result.run.leaseUntil]).toEqual([null, null, null]);
  });

  it('retomar con otro turno no pisa el de la corrida abierta', async () => {
    await openOrResumeRun(deps, { ...baseRun, lease: A });
    const second = await openOrResumeRun(deps, { ...baseRun, lease: B });
    expect(second.kind).toBe('resumed');
    expect(second.run.leaseHolder).toBe('inst-A');
  });
});

describe('renewLease y releaseLease', () => {
  it('renewLease devuelve true para el dueño y false si otra máquina tomó el turno', async () => {
    await openOrResumeRun(deps, { ...baseRun, lease: A });
    expect(await renewLease(deps, 1, A)).toBe(true);
    await acquireLease(deps, 1, { ...B, takeOver: true });
    expect(await renewLease(deps, 1, A)).toBe(false);
    expect((await leaseRow()).lease_holder).toBe('inst-B');
  });

  it('renewLease devuelve false si la corrida ya se cerró', async () => {
    const opened = await openOrResumeRun(deps, { ...baseRun, lease: A });
    await closeRun(deps, opened.run.id, new Date());
    expect(await renewLease(deps, 1, A)).toBe(false);
  });

  it('renewLease de un turno vencido, si nadie lo tomó, lo recupera (true)', async () => {
    await openOrResumeRun(deps, { ...baseRun, lease: A });
    await expireLease();
    expect(await renewLease(deps, 1, A)).toBe(true);
  });

  it('releaseLease del dueño deja los tres campos en nulo', async () => {
    await openOrResumeRun(deps, { ...baseRun, lease: A });
    expect(await releaseLease(deps, 1, 'inst-A')).toBe(true);
    expect(await leaseRow()).toEqual({ lease_holder: null, lease_host: null, lease_until: null });
  });

  it('releaseLease de un holder ajeno no libera nada', async () => {
    await openOrResumeRun(deps, { ...baseRun, lease: A });
    expect(await releaseLease(deps, 1, 'inst-B')).toBe(false);
    expect((await leaseRow()).lease_holder).toBe('inst-A');
  });

  it('tras liberar, otra máquina toma el turno sin take-over', async () => {
    await openOrResumeRun(deps, { ...baseRun, lease: A });
    await releaseLease(deps, 1, 'inst-A');
    expect((await acquireLease(deps, 1, { ...B, takeOver: false })).kind).toBe('acquired');
  });
});

describe('startPaperRun', () => {
  const input = (lease = A, extra: Partial<Parameters<typeof startPaperRun>[1]> = {}) => ({
    lease,
    takeOver: false,
    configHash: 'h1',
    config: { costs: { takerFee: 0.0005 }, capital: 50 },
    startedAt: START.getTime(),
    ...extra,
  });

  it('crea una corrida nueva con el turno tomado y nada registrado', async () => {
    const started = await startPaperRun(bindStore(deps), input());
    expect(started.resumed).toBe(false);
    expect(started.run.leaseHolder).toBe('inst-A');
    expect(started.run.startedAt.getTime()).toBe(START.getTime());
    expect(started.recorded).toEqual({ signals: [], decisions: [], outcomes: [] });
  });

  it('retoma la corrida abierta si el turno es propio, y toma el turno vencido de otra máquina', async () => {
    const first = await startPaperRun(bindStore(deps), input());
    const again = await startPaperRun(bindStore(deps), input(A));
    expect(again.resumed).toBe(true);
    expect(again.run.id).toBe(first.run.id);
    await expireLease();
    const other = await startPaperRun(bindStore(deps), input(B));
    expect(other.resumed).toBe(true);
    expect(other.run.id).toBe(first.run.id);
    expect((await leaseRow()).lease_holder).toBe('inst-B');
  });

  it('lanza lease_held con el host, la hora y --take-over si otra máquina lo tiene vivo', async () => {
    await startPaperRun(bindStore(deps), input());
    const until = (await leaseRow()).lease_until as Date;
    const error = await startPaperRun(bindStore(deps), input(B)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaperStartError);
    const failure = error as PaperStartError;
    expect(failure.code).toBe('lease_held');
    expect(failure.message).toContain('maquina-A');
    expect(failure.message).toContain(until.toISOString());
    expect(failure.message).toContain('--take-over');
    expect((await leaseRow()).lease_holder).toBe('inst-A');
  });

  it('con takeOver toma el turno vivo', async () => {
    await startPaperRun(bindStore(deps), input());
    const started = await startPaperRun(bindStore(deps), input(B, { takeOver: true }));
    expect(started.resumed).toBe(true);
    expect((await leaseRow()).lease_holder).toBe('inst-B');
  });

  it('lanza config_changed con la ruta del parámetro y --new-run, sin tocar el turno', async () => {
    await startPaperRun(bindStore(deps), input());
    const error = await startPaperRun(bindStore(deps), input(A, { configHash: 'h2', config: { costs: { takerFee: 0.001 }, capital: 50 } })).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(PaperStartError);
    const failure = error as PaperStartError;
    expect(failure.code).toBe('config_changed');
    expect(failure.message).toContain('costs.takerFee');
    expect(failure.message).not.toContain('capital');
    expect(failure.message).toContain('--new-run');
  });

  it('config_changed con otra máquina con turno vivo falla sin tomar el turno', async () => {
    await startPaperRun(bindStore(deps), input());
    const error = await startPaperRun(bindStore(deps), input(B, { configHash: 'h2' })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaperStartError);
    expect((await leaseRow()).lease_holder).toBe('inst-A');
  });
});

describe('changedConfigPaths', () => {
  it('devuelve vacío si son iguales', () => {
    expect(changedConfigPaths({ a: 1, b: { c: [1, 2] } }, { a: 1, b: { c: [1, 2] } })).toEqual([]);
  });

  it('nombra las rutas anidadas que cambiaron, ordenadas', () => {
    expect(
      changedConfigPaths(
        { risk: { maxBots: 1, deep: { x: 1 } }, costs: { takerFee: 0.1 }, same: 'a' },
        { risk: { maxBots: 2, deep: { x: 2 } }, costs: { takerFee: 0.1 }, same: 'a' },
      ),
    ).toEqual(['risk.deep.x', 'risk.maxBots']);
  });

  it('detecta claves agregadas y quitadas', () => {
    expect(changedConfigPaths({ a: 1 }, { b: 1 })).toEqual(['a', 'b']);
  });

  it('un arreglo distinto cuenta como un cambio en su ruta', () => {
    expect(changedConfigPaths({ symbols: ['SOL'] }, { symbols: ['SOL', 'XRP'] })).toEqual(['symbols']);
  });

  it('valores no objeto distintos dan la raíz', () => {
    expect(changedConfigPaths(1, 2)).toEqual(['(raíz)']);
  });
});
