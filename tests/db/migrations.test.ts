// Prueba checkMigrations contra PGlite: la base del helper queda al día y una migración sin aplicar se detecta y se nombra.
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkMigrations, rowsOf, type Db } from '../../src/db/client.js';
import * as schema from '../../src/db/schema.js';
import { createTestDb, type TestDb } from '../helpers/db.js';

const FIXTURE_DIR = 'tests/fixtures/migrations';

describe('createTestDb y checkMigrations', () => {
  let testDb: TestDb;

  beforeAll(async () => {
    testDb = await createTestDb();
  });

  afterAll(async () => {
    await testDb.close();
  });

  it('createTestDb aplica las migraciones del proyecto y checkMigrations pasa', async () => {
    await expect(checkMigrations(testDb.db)).resolves.toBeUndefined();
  });

  it('PGlite responde a select version() con Postgres', async () => {
    const result = await testDb.db.execute(sql`select version() as version`);
    const [row] = rowsOf<{ version: string }>(result);
    // Se registra la versión que trae PGlite, por si difiere de Postgres 16 del servidor.
    console.log(`PGlite version(): ${row?.version}`);
    expect(row?.version).toMatch(/^PostgreSQL \d+/);
  });
});

describe('checkMigrations con una migración de prueba', () => {
  let client: PGlite;
  let pg: PgliteDatabase<typeof schema>;
  let db: Db;

  beforeAll(() => {
    client = new PGlite();
    pg = drizzle(client, { schema });
    db = pg;
  });

  afterAll(async () => {
    await client.close();
  });

  it('falla y nombra la migración cuando no se aplicó', async () => {
    await expect(checkMigrations(db, FIXTURE_DIR)).rejects.toThrow(/0000_fixture_tabla_prueba/);
  });

  it('pasa después de aplicarla con migrate', async () => {
    await migrate(pg, { migrationsFolder: FIXTURE_DIR });
    await expect(checkMigrations(db, FIXTURE_DIR)).resolves.toBeUndefined();
  });

  it('aplicar migrate dos veces no falla ni duplica', async () => {
    await migrate(pg, { migrationsFolder: FIXTURE_DIR });
    const result = await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    expect(rowsOf<{ n: number }>(result)[0]?.n).toBe(1);
  });

  it('falla si falta la carpeta de migraciones (no da por buena la base)', async () => {
    await expect(checkMigrations(db, 'tests/fixtures/no-existe')).rejects.toThrow();
  });
});
