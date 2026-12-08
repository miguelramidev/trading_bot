// Esquema Zod de las variables de entorno y su lectura validada.
import { z } from 'zod';

/** URL de conexión a Postgres: solo protocolo postgres o postgresql. */
const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });

/** Variables de entorno que usa el proceso. Sin valores por defecto para secretos. */
export const envSchema = z.object({
  /** Entorno de ejecución. */
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Nivel mínimo de los logs de Pino. */
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Conexión a Postgres de desarrollo (contiene la contraseña: no se registra). */
  DATABASE_URL: postgresUrl,
  /** Conexión a Postgres de pruebas; solo la necesitan los tests de base de datos. */
  DATABASE_URL_TEST: postgresUrl.optional(),
});

/** Entorno ya validado y tipado. */
export type Env = z.infer<typeof envSchema>;

/**
 * Valida un objeto de entorno (por ejemplo `process.env`).
 * @throws Error con un mensaje que lista cada variable faltante o inválida.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  // Una variable vacía (`LOG_LEVEL=`) cuenta como ausente: toma el default o queda sin definir.
  const present = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''));
  const result = envSchema.safeParse(present);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Entorno inválido (ver el archivo de ejemplo de entorno):\n${problems}`);
  }
  return result.data;
}
