// Configuración de drizzle-kit: esquema en src/db/schema.ts, migraciones en src/db/migrations/.
import { defineConfig } from 'drizzle-kit';

const url = process.env['DATABASE_URL'];
if (!url) {
  throw new Error('Falta la variable de entorno DATABASE_URL (ver el archivo de ejemplo de entorno).');
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  dbCredentials: { url },
});
