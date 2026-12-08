// Helper de tests: una base PGlite en memoria con las migraciones reales del proyecto, sin red ni Docker.
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import * as schema from '../../src/db/schema.js';
import { DEFAULT_MIGRATIONS_DIR, type Db } from '../../src/db/client.js';

/** Base de prueba: `db` para pasar a los repositorios, `client` para consultas directas y `close`. */
export interface TestDb {
  db: Db;
  client: PGlite;
  close: () => Promise<void>;
}

/**
 * Crea una base PGlite en memoria y le aplica las migraciones de `src/db/migrations`.
 * PGlite es de una conexión: usar una instancia por archivo de test y limpiar con TRUNCATE.
 */
export async function createTestDb(): Promise<TestDb> {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: DEFAULT_MIGRATIONS_DIR });
  return { db, client, close: () => client.close() };
}
