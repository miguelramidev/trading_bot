// Esquema Zod de las variables de entorno y su lectura validada.
import postgres from 'postgres';
import { z } from 'zod';

/** URL de conexión a Postgres: solo protocolo postgres o postgresql. */
const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });

/** Hosts que se aceptan sin cifrado (base local de Docker Compose), como los entrega postgres.js. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/**
 * Valida una cadena de conexión con lo que postgres.js realmente interpreta (hosts y SSL), no con
 * una lectura propia: así no se puede esconder un host remoto ni un `sslmode` repetido, un
 * parámetro `host` o un `#`. Si algún host no es local, el SSL tiene que ser `verify-full`
 * (en postgres.js `require` cifra pero no verifica el certificado). No conecta.
 * @returns los hosts a los que conectaría (para registrarlos: la cadena lleva la contraseña).
 * @throws Error sin la cadena (lleva la contraseña) si no es válida.
 */
export function validateDatabaseUrl(url: string): string[] {
  let hosts: string[];
  let ssl: unknown;
  const client = (() => {
    try {
      return postgres(url);
    } catch {
      throw new Error('la cadena de conexión no se puede interpretar');
    }
  })();
  try {
    hosts = client.options.host;
    ssl = client.options.ssl;
  } finally {
    void client.end();
  }
  if (!hosts.every((host) => LOCAL_HOSTS.has(host)) && ssl !== 'verify-full') {
    throw new Error('un host que no es local necesita sslmode=verify-full (una sola vez) en la cadena de conexión');
  }
  return hosts;
}

/** Variables de entorno que usa el proceso. Sin valores por defecto para secretos. */
export const envSchema = z.object({
  /** Entorno de ejecución. */
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Nivel mínimo de los logs de Pino. */
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /**
   * Conexión a Postgres, con pooler (contiene la contraseña: no se registra).
   * Si el host no es local, exige `sslmode=verify-full`.
   */
  DATABASE_URL: postgresUrl.superRefine((value, ctx) => {
    try {
      validateDatabaseUrl(value);
    } catch (error) {
      ctx.addIssue({ code: 'custom', message: (error as Error).message });
    }
  }),
  /** Modo de ejecución. Por ahora solo existe el papel: `live` falla al arrancar hasta que exista el modo real. */
  MODE: z
    .enum(['paper', 'live'])
    .default('paper')
    .refine((mode) => mode === 'paper', { message: 'El modo real todavía no existe; el bot solo corre en papel' }),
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
