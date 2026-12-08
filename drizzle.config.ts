// Configuración de drizzle-kit: esquema en src/db/schema.ts, migraciones en src/db/migrations/.
// Usa la conexión directa (sin pooler): las migraciones no deben pasar por PgBouncer.
// `generate` no se conecta, así que solo los demás comandos exigen y validan la variable.
import { defineConfig } from 'drizzle-kit';
import { validateDatabaseUrl } from './src/config/env.js';

const isGenerate = process.argv.includes('generate');
const url = process.env['DATABASE_URL_UNPOOLED'];

/** Valida la cadena directa y registra solo el host (nunca la cadena). */
function credentialsFor(connection: string | undefined) {
  if (!connection) {
    throw new Error('Falta la variable de entorno DATABASE_URL_UNPOOLED (ver .env.example).');
  }
  let hosts: string[];
  try {
    hosts = validateDatabaseUrl(connection);
  } catch (error) {
    throw new Error(`DATABASE_URL_UNPOOLED inválida: ${(error as Error).message}`, { cause: error });
  }
  console.log(`db:migrate: host ${hosts.join(', ')}`);
  return { dbCredentials: { url: connection } };
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  ...(isGenerate ? {} : credentialsFor(url)),
});
