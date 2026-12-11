// Pruebas del turno de la corrida (TB-38): la migración 0001 sobre datos existentes, el CHECK y la consulta de tomar/renovar.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../tests/helpers/db.js';
import { DEFAULT_MIGRATIONS_DIR } from './client.js';

const INSERT_RUN = `insert into runs (mode, started_at, config_hash, config) values ('paper', now(), 'h', '{}')`;
// Patrón que usará el store: toma o renueva solo si el turno es propio, está vencido o nadie lo tiene.
const TAKE = `update runs set lease_holder = $1, lease_host = $2, lease_until = now() + interval '2 hours'
  where mode = 'paper' and ended_at is null
    and (lease_holder = $1 or lease_until is null or lease_until < now())
  returning id`;

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await t.client.exec('TRUNCATE runs RESTART IDENTITY CASCADE');
});

describe('migración 0001', () => {
  it('sube sobre la 0000 con una corrida existente y deja el turno nulo', async () => {
    const client = new PGlite();
    await client.exec(readFileSync(join(DEFAULT_MIGRATIONS_DIR, '0000_paper_registry.sql'), 'utf8').replaceAll('--> statement-breakpoint', ''));
    await client.exec(INSERT_RUN);
    await client.exec(readFileSync(join(DEFAULT_MIGRATIONS_DIR, '0001_run_lease.sql'), 'utf8').replaceAll('--> statement-breakpoint', ''));
    const res = await client.query<{ lease_holder: string | null; lease_host: string | null; lease_until: Date | null }>(
      'select lease_holder, lease_host, lease_until from runs',
    );
    expect(res.rows).toEqual([{ lease_holder: null, lease_host: null, lease_until: null }]);
    await client.close();
  });
});

describe('check del turno', () => {
  it('rechaza holder sin vencimiento o sin host, y acepta los tres o ninguno', async () => {
    await t.client.exec(INSERT_RUN);
    await expect(t.client.exec(`update runs set lease_holder = 'a', lease_host = 'pc'`)).rejects.toThrow(/runs_lease_all_or_none/);
    await expect(t.client.exec(`update runs set lease_holder = 'a', lease_until = now()`)).rejects.toThrow(/runs_lease_all_or_none/);
    await expect(t.client.exec(`update runs set lease_until = now()`)).rejects.toThrow(/runs_lease_all_or_none/);
    await expect(t.client.exec(`update runs set lease_holder = 'a', lease_host = 'pc', lease_until = now()`)).resolves.toBeDefined();
  });
});

describe('tomar y renovar el turno', () => {
  it('toma si nadie lo tiene, lo niega si otro está vivo y lo toma si venció', async () => {
    await t.client.exec(INSERT_RUN);
    expect((await t.client.query(TAKE, ['A', 'pc-a'])).rows).toHaveLength(1);
    // B no puede: A está vivo.
    expect((await t.client.query(TAKE, ['B', 'pc-b'])).rows).toHaveLength(0);
    // A renueva el suyo.
    expect((await t.client.query(TAKE, ['A', 'pc-a'])).rows).toHaveLength(1);
    // Vence: B lo toma y A ya no puede.
    await t.client.exec(`update runs set lease_until = now() - interval '1 second'`);
    expect((await t.client.query(TAKE, ['B', 'pc-b'])).rows).toHaveLength(1);
    expect((await t.client.query(TAKE, ['A', 'pc-a'])).rows).toHaveLength(0);
    const res = await t.client.query<{ lease_holder: string; lease_host: string }>('select lease_holder, lease_host from runs');
    expect(res.rows[0]).toEqual({ lease_holder: 'B', lease_host: 'pc-b' });
  });
});
