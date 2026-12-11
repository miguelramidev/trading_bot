// QA de TB-38 (parte 1): turno de la corrida. Migración aditiva, vuelta de turnos (renovar vencido, take-over, concurrencia, liberar) y journal.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../tests/helpers/db.js';
import { DEFAULT_MIGRATIONS_DIR } from './client.js';

const sqlOf = (file: string): string => readFileSync(join(DEFAULT_MIGRATIONS_DIR, file), 'utf8').replaceAll('--> statement-breakpoint', '');

const INSERT_RUN = `insert into runs (mode, started_at, config_hash, config) values ('paper', now(), 'h', '{}')`;
const TAKE = `update runs set lease_holder = $1, lease_host = $2, lease_until = now() + interval '2 hours'
  where mode = 'paper' and ended_at is null
    and (lease_holder = $1 or lease_until is null or lease_until < now())
  returning id`;
// --take-over: la misma consulta sin la condición de turno.
const TAKE_OVER = `update runs set lease_holder = $1, lease_host = $2, lease_until = now() + interval '2 hours'
  where mode = 'paper' and ended_at is null
  returning id`;
const RELEASE = `update runs set lease_holder = null, lease_host = null, lease_until = null where mode = 'paper' and ended_at is null`;

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await t.client.exec('TRUNCATE runs RESTART IDENTITY CASCADE');
  await t.client.exec(INSERT_RUN);
});

const holder = async (): Promise<{ lease_holder: string | null; lease_host: string | null }> =>
  (await t.client.query<{ lease_holder: string | null; lease_host: string | null }>('select lease_holder, lease_host from runs')).rows[0]!;

describe('turno de la corrida: vuelta de turnos', () => {
  it('el holder propio renueva aunque su turno ya venció', async () => {
    await t.client.query(TAKE, ['A', 'pc-a']);
    await t.client.exec(`update runs set lease_until = now() - interval '1 hour'`);
    expect((await t.client.query(TAKE, ['A', 'pc-a'])).rows).toHaveLength(1);
    const res = await t.client.query<{ vivo: boolean }>(`select lease_until > now() + interval '1 hour' as vivo from runs`);
    expect(res.rows[0]!.vivo).toBe(true);
  });

  it('take-over pisa un turno vivo de otro y el holder viejo ya no renueva', async () => {
    await t.client.query(TAKE, ['A', 'pc-a']);
    expect((await t.client.query(TAKE_OVER, ['B', 'pc-b'])).rows).toHaveLength(1);
    expect(await holder()).toEqual({ lease_holder: 'B', lease_host: 'pc-b' });
    expect((await t.client.query(TAKE, ['A', 'pc-a'])).rows).toHaveLength(0);
    expect(await holder()).toEqual({ lease_holder: 'B', lease_host: 'pc-b' });
  });

  it('con dos UPDATE concurrentes de holders distintos sobre un turno vencido gana uno solo', async () => {
    await t.client.query(TAKE, ['A', 'pc-a']);
    await t.client.exec(`update runs set lease_until = now() - interval '1 second'`);
    const [rb, rc] = await Promise.all([t.client.query(TAKE, ['B', 'pc-b']), t.client.query(TAKE, ['C', 'pc-c'])]);
    expect(rb.rows.length + rc.rows.length).toBe(1);
    const final = await holder();
    expect(final.lease_holder).toBe(rb.rows.length === 1 ? 'B' : 'C');
    expect(final.lease_host).toBe(rb.rows.length === 1 ? 'pc-b' : 'pc-c');
  });

  it('liberar el turno deja los tres en null y otra máquina lo toma enseguida', async () => {
    await t.client.query(TAKE, ['A', 'pc-a']);
    // Vivo para B antes de liberar.
    expect((await t.client.query(TAKE, ['B', 'pc-b'])).rows).toHaveLength(0);
    await t.client.exec(RELEASE);
    const raw = await t.client.query<{ lease_until: Date | null }>('select lease_until from runs');
    expect(await holder()).toEqual({ lease_holder: null, lease_host: null });
    expect(raw.rows[0]!.lease_until).toBeNull();
    expect((await t.client.query(TAKE, ['B', 'pc-b'])).rows).toHaveLength(1);
    expect(await holder()).toEqual({ lease_holder: 'B', lease_host: 'pc-b' });
  });

  it('no toma ni pisa el turno de una corrida ya cerrada', async () => {
    await t.client.exec(`update runs set ended_at = now()`);
    expect((await t.client.query(TAKE, ['A', 'pc-a'])).rows).toHaveLength(0);
    expect((await t.client.query(TAKE_OVER, ['A', 'pc-a'])).rows).toHaveLength(0);
  });
});

describe('migración 0001 solo aditiva', () => {
  it('conserva intactas las filas de runs, signals, decisions y outcomes', async () => {
    const c = new PGlite();
    await c.exec(sqlOf('0000_paper_registry.sql'));
    await c.exec(`insert into runs (mode, started_at, config_hash, config) values ('paper', '2026-01-02T03:04:05Z', 'ñandú-é', '{"k":"acción 😀"}')`);
    await c.exec(`insert into signals (run_id, symbol, strategy, decided_at, status, daily_trend, decision_price, max_loss_usdt)
      values (1, 'BTCUSDT', 'dca', '2026-01-02T04:00:00Z', 'approved', 'up', 123456789012.123456, 9007199254740993)`);
    await c.exec(`insert into decisions (signal_id, kind, declared_price, marked_at, telegram_update_id)
      values (1, 'entry_price', 100.5, '2026-01-02T05:00:00Z', 9007199254740993)`);
    await c.exec(`insert into outcomes (signal_id, status, source) values (1, 'not_opened', 'simulated')`);
    const snap = async (): Promise<Record<string, unknown[]>> => {
      const out: Record<string, unknown[]> = {};
      for (const tbl of ['signals', 'decisions', 'outcomes']) {
        out[tbl] = (await c.query(`select to_jsonb(x)::text as j from ${tbl} x order by 1`)).rows;
      }
      // Solo las columnas viejas de runs.
      out.runs = (await c.query(`select id, mode, started_at, ended_at, config_hash, config, created_at from runs`)).rows;
      return out;
    };
    const before = await snap();
    await c.exec(sqlOf('0001_run_lease.sql'));
    expect(await snap()).toEqual(before);
    expect(before.signals).toHaveLength(1);
    expect(before.decisions).toHaveLength(1);
    expect(before.outcomes).toHaveLength(1);
    expect(before.runs).toHaveLength(1);
    // Los índices y la identidad siguen: otra corrida abierta de paper sigue rechazada.
    await expect(c.exec(`insert into runs (mode, started_at, config_hash, config) values ('paper', now(), 'x', '{}')`)).rejects.toThrow(/runs_one_open_per_mode/);
    await c.close();
  });

  it('el SQL solo agrega columnas nulas y un check, sin borrar ni reescribir datos', () => {
    const body = sqlOf('0001_run_lease.sql')
      .split('\n')
      .filter((l) => !l.trim().startsWith('--'))
      .join('\n');
    const stmts = body.split(';').map((s) => s.trim()).filter(Boolean);
    expect(stmts).toHaveLength(4);
    for (const s of stmts) expect(s).toMatch(/^ALTER TABLE "runs" ADD (COLUMN "lease_(holder|host|until)" (text|timestamp with time zone)|CONSTRAINT "runs_lease_all_or_none" CHECK)/);
    expect(body).not.toMatch(/\b(DROP|DELETE|TRUNCATE|UPDATE|INSERT|NOT NULL|DEFAULT|ALTER COLUMN|RENAME)\b/i);
  });

  it('las tres columnas nuevas son nulas, sin default, con el tipo esperado', async () => {
    const res = await t.client.query<{ column_name: string; is_nullable: string; column_default: string | null; data_type: string }>(
      `select column_name, is_nullable, column_default, data_type from information_schema.columns
       where table_name = 'runs' and column_name like 'lease_%' order by column_name`,
    );
    expect(res.rows).toEqual([
      { column_name: 'lease_holder', is_nullable: 'YES', column_default: null, data_type: 'text' },
      { column_name: 'lease_host', is_nullable: 'YES', column_default: null, data_type: 'text' },
      { column_name: 'lease_until', is_nullable: 'YES', column_default: null, data_type: 'timestamp with time zone' },
    ]);
  });
});

describe('meta/_journal.json', () => {
  type Journal = { entries: { idx: number; tag: string; when: number; version: string; breakpoints: boolean }[] };
  const journal = (text: string): Journal => JSON.parse(text) as Journal;
  const current = journal(readFileSync(join(DEFAULT_MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8'));

  it('tiene la 0001 justo después de la 0000 y con fecha posterior', () => {
    expect(current.entries.map((e) => [e.idx, e.tag])).toEqual([
      [0, '0000_paper_registry'],
      [1, '0001_run_lease'],
    ]);
    expect(current.entries[1]!.when).toBeGreaterThan(current.entries[0]!.when);
  });

  it('no cambió la entrada ni el SQL de la 0000 respecto de HEAD (ya está aplicada en Neon)', () => {
    const git = (p: string): string => execFileSync('git', ['show', `HEAD:${p}`], { encoding: 'utf8' });
    const head = journal(git('src/db/migrations/meta/_journal.json'));
    expect(current.entries[0]).toEqual(head.entries[0]);
    expect(readFileSync(join(DEFAULT_MIGRATIONS_DIR, '0000_paper_registry.sql'), 'utf8')).toBe(git('src/db/migrations/0000_paper_registry.sql'));
  });
});
