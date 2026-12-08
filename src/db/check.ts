// Comando `pnpm db:check`: conecta a la base de DATABASE_URL, muestra host, versión y usuario,
// verifica las migraciones y cierra. Termina en 0 si todo está bien y en 1 si no.
import { sql } from 'drizzle-orm';
import { pino } from 'pino';
import { parseEnv, validateDatabaseUrl } from '../config/env.js';
import { checkMigrations, createDb, dbErrorCode, rowsOf } from './client.js';

/** Conecta, registra el estado de la base y verifica las migraciones. Cierra la conexión siempre. */
async function main(): Promise<void> {
  const env = parseEnv(process.env);
  const logger = pino({ level: env.LOG_LEVEL });
  const { db, close } = createDb(env.DATABASE_URL, logger);
  try {
    const result = await db.execute(sql`select version() as version, current_user as current_user`);
    const info = rowsOf<{ version: string; current_user: string }>(result)[0];
    logger.info(
      { host: validateDatabaseUrl(env.DATABASE_URL).join(', '), version: info?.version, user: info?.current_user },
      'db:check: conectado',
    );
    await checkMigrations(db);
    logger.info('db:check: migraciones al día');
  } finally {
    await close();
  }
}

try {
  await main();
} catch (error) {
  // Sin la cadena de conexión: solo el mensaje y el código del error.
  const code = dbErrorCode(error);
  console.error(error instanceof Error ? error.message : error, code === undefined ? '' : `(${code})`);
  process.exit(1);
}
