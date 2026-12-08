// Cliente de base de datos: Drizzle sobre postgres.js ajustado para Neon, clasificación de errores
// (con reintento y aviso de cuota agotada) y verificación de migraciones pendientes.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type { Logger } from 'pino';
import postgres from 'postgres';
import { z } from 'zod';
import { validateDatabaseUrl } from '../config/env.js';
import * as schema from './schema.js';

/** Base de Drizzle con nuestro esquema; sirve igual para postgres.js y para PGlite (tests). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

/** Solo los métodos de log que usa este módulo. */
export type DbLogger = Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>;

/** Tipo de falla de base de datos, según lo que hay que hacer con ella. */
export type DbErrorKind = 'quota' | 'connection' | 'other';

/** Carpeta de migraciones de Drizzle del proyecto (no depende del directorio de trabajo). */
export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('./migrations', import.meta.url));

/** SQLSTATE que Neon devuelve cuando se agota la cuota del plan. */
const QUOTA_SQLSTATE = '53000';

/** Códigos de corte de conexión en los que la consulta todavía no se había enviado: se puede reintentar. */
const RETRYABLE_CODES = new Set([
  'CONNECT_TIMEOUT',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENOTFOUND',
  '57P03', // cannot_connect_now: la compute se está despertando
]);

/** Códigos de corte de conexión en los que no se sabe si la consulta llegó a ejecutarse: no se reintenta. */
const AMBIGUOUS_CODES = new Set([
  'CONNECTION_CLOSED',
  'CONNECTION_DESTROYED',
  'CONNECTION_ENDED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  '57P01', // admin_shutdown: la compute se está apagando
  '57P02', // crash_shutdown
]);

/** Espera antes de reintentar un corte de conexión (ms): cubre el despertar de la compute. */
const RETRY_DELAY_MS = 2_000;

/** Tiempo mínimo entre dos logs de cuota agotada (ms). */
const QUOTA_LOG_INTERVAL_MS = 60 * 60 * 1_000;

/** Opciones de postgres.js: pocas conexiones y reciclaje para que la compute pueda dormirse. */
const POSTGRES_OPTIONS = {
  max: 2,
  idle_timeout: 20,
  max_lifetime: 30 * 60,
  connect_timeout: 15,
} as const;

/** Código del error (SQLSTATE o del sistema); mira también `cause`, donde Drizzle envuelve el original. */
export function dbErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Clasifica un error de base: cuota agotada (`53000`), corte de conexión u otro. */
export function classifyDbError(error: unknown): DbErrorKind {
  const code = dbErrorCode(error);
  if (code === QUOTA_SQLSTATE) return 'quota';
  if (code !== undefined && (RETRYABLE_CODES.has(code) || AMBIGUOUS_CODES.has(code))) return 'connection';
  return 'other';
}

/** `true` si la falla ocurrió antes de enviar la consulta, así que repetirla no puede duplicar nada. */
export function isSafeToRetry(error: unknown): boolean {
  const code = dbErrorCode(error);
  return code !== undefined && RETRYABLE_CODES.has(code);
}

/** Dependencias del reloj, para probar el reintento y el límite del log sin esperar. */
export interface GuardDeps {
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const realDeps: GuardDeps = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

/**
 * Arma `run(operation)`: ejecuta una operación de base, la reintenta una vez solo si la falla fue
 * previa a enviar la consulta (`isSafeToRetry`) y registra los errores (sin parámetros de la
 * consulta). Siempre vuelve a lanzar el error.
 *
 * Usar solo con operaciones idempotentes: un corte después del COMMIT no se reintenta, pero la
 * operación puede haberse aplicado. Las escrituras (TB-12, TB-14) deben llevar una clave única con
 * `ON CONFLICT DO NOTHING`, para que repetirlas no duplique datos.
 */
export function createDbGuard(logger: DbLogger, deps: GuardDeps = realDeps) {
  let lastQuotaLogAt = Number.NEGATIVE_INFINITY;

  function report(error: unknown): void {
    const kind = classifyDbError(error);
    const code = dbErrorCode(error);
    if (kind === 'quota') {
      if (deps.now() - lastQuotaLogAt >= QUOTA_LOG_INTERVAL_MS) {
        lastQuotaLogAt = deps.now();
        logger.error({ event: 'db_quota_exceeded', code }, 'base de datos: cuota agotada');
      }
      return;
    }
    const log = kind === 'connection' ? logger.warn.bind(logger) : logger.error.bind(logger);
    log({ event: 'db_error', kind, code }, 'base de datos: la operación falló');
  }

  return async function run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (!isSafeToRetry(error)) {
        report(error);
        throw error;
      }
    }
    await deps.sleep(RETRY_DELAY_MS);
    try {
      return await operation();
    } catch (error) {
      report(error);
      throw error;
    }
  };
}

/** Base lista para usar: `db` de Drizzle, `run` con reintento y errores registrados, y `close`. */
export interface DbHandle {
  db: Db;
  run: ReturnType<typeof createDbGuard>;
  close: () => Promise<void>;
}

/**
 * Crea el cliente de base. Conecta recién con la primera consulta.
 * Registra solo el host: nunca la cadena de conexión.
 */
export function createDb(url: string, logger: DbLogger): DbHandle {
  const client = postgres(url, {
    ...POSTGRES_OPTIONS,
    onnotice: (notice) => logger.debug({ notice: notice.message }, 'base de datos: aviso de Postgres'),
  });
  logger.info({ host: validateDatabaseUrl(url).join(', ') }, 'base de datos: cliente creado');
  return {
    db: drizzle(client, { schema }),
    run: createDbGuard(logger),
    close: () => client.end(),
  };
}

/** `_journal.json` de drizzle-kit: solo los campos que usamos. */
const journalSchema = z.object({ entries: z.array(z.object({ tag: z.string(), when: z.number() })) });

/** Filas de un resultado de `db.execute`: postgres.js devuelve un arreglo; PGlite, `{ rows }`. */
export function rowsOf<Row>(result: unknown): Row[] {
  if (Array.isArray(result)) return result as Row[];
  return (result as { rows: Row[] }).rows;
}

/** Marcas de tiempo (`created_at`) de las migraciones que la base ya aplicó. */
async function readAppliedMigrations(db: Db): Promise<Set<number>> {
  try {
    const result = await db.execute(sql`select created_at from drizzle.__drizzle_migrations`);
    const rows = rowsOf<{ created_at: string | number }>(result);
    return new Set(rows.map((row) => Number(row.created_at)));
  } catch (error) {
    // 42P01: la tabla de control no existe, o sea que no se aplicó ninguna migración.
    if (dbErrorCode(error) === '42P01') return new Set();
    throw error;
  }
}

/**
 * Verifica que la base tenga aplicadas todas las migraciones de la carpeta. No aplica nada.
 * @throws Error que nombra las migraciones pendientes.
 */
export async function checkMigrations(
  db: Db,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR,
): Promise<void> {
  const journalPath = `${migrationsDir}/meta/_journal.json`;
  const raw = await readFile(journalPath, 'utf8');
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (cause) {
    throw new Error(`${journalPath} no es un JSON válido`, { cause });
  }
  const parsed = journalSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`${journalPath} no tiene el formato de drizzle-kit (falta la lista "entries").`);
  }
  const journal = parsed.data;
  if (journal.entries.length === 0) return;
  const applied = await readAppliedMigrations(db);
  const pending = journal.entries.filter((entry) => !applied.has(entry.when)).map((entry) => entry.tag);
  if (pending.length > 0) {
    throw new Error(
      `Faltan migraciones por aplicar: ${pending.join(', ')}. Corré pnpm db:migrate (o db:migrate:main para la rama main).`,
    );
  }
}
