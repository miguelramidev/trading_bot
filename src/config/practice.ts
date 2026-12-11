// Parámetros del panel de práctica (TB-46, docs/design/TB-46-panel-replay-servidor.md, sección 1), validados con Zod.
// El panel solo lee la caché de velas: ninguno de estos valores entra en la foto del modo papel ni en el backtest.
import { z } from 'zod';

const positiveInt = z.number().int().positive();
/** Fecha `AAAA-MM-DD` que existe en el calendario (UTC). */
const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'tiene que ser una fecha AAAA-MM-DD')
  .refine(
    (value) => {
      const time = new Date(`${value}T00:00:00Z`).getTime();
      return Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
    },
    { message: 'no es una fecha del calendario' },
  );

/** Zona horaria IANA que `Intl` conoce (no lanza). */
function isKnownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Parámetros del panel de práctica. */
export const practiceConfigSchema = z.strictObject({
  /** Único par del panel. */
  symbol: z.string().min(1).default('BTCUSDT'),
  /** Primer "ahora" posible de una sesión (00:00 UTC de ese día). */
  rangeFrom: isoDay.default('2021-01-01'),
  /** Último "ahora" posible (00:00 UTC de ese día); `null` es el fin de la caché menos `minRunwayDays`. */
  rangeTo: isoDay.nullable().default(null),
  /** Días de datos que tiene que haber después del inicio, para que la sesión tenga recorrido. */
  minRunwayDays: positiveInt.default(30),
  /** Días visibles antes del inicio (calentamiento a la vista, decisión 13 del CEO). Los indicadores igual usan su ventana completa. */
  initialHistoryDays: positiveInt.default(20),
  /** Paso mínimo del cursor: la decisión de la tendencia es en cada cierre de 15m. */
  stepInterval: z.literal('15m').default('15m'),
  /** Tope de velas por pedido de avance, por temporalidad (7 días en cada una). */
  maxAdvance: z.strictObject({ '15m': positiveInt.default(672), '1h': positiveInt.default(168) }).default({ '15m': 672, '1h': 168 }),
  /** Tope de velas por temporalidad en el estado de una sesión (las más nuevas). */
  stateCandleLimit: positiveInt.default(3000),
  /** Sorteos del inicio antes de rendirse, si los puntos caen en huecos o sin historia. */
  maxStartAttempts: positiveInt.default(50),
  /** Época ficticia del tiempo de sesión, en segundos: 2000-01-01 00:00 UTC. Cae en la medianoche de `anchorTimeZone` del día de inicio. */
  fakeEpochSeconds: z.number().int().nonnegative().default(946_684_800),
  /** Zona horaria IANA cuya medianoche del día de inicio es el ancla del tiempo de sesión: `hh:mm` es la hora real de esa zona (decisión 1 del CEO). */
  anchorTimeZone: z
    .string()
    .refine(isKnownTimeZone, { message: 'no es una zona horaria IANA válida' })
    .default('America/Asuncion'),
  /** Puerto del servidor local (el comando lo cambia con `--port`). */
  port: z.number().int().min(1024).max(65535).default(4646),
  /** Archivo SQLite de las sesiones (aparte de la caché de velas, que se puede borrar). */
  storePath: z.string().min(1).default('data/practice/practice.db'),
  /** Carpeta del build del cliente que sirve el servidor, si existe. */
  staticDir: z.string().min(1).default('web/dist'),
});

/** Configuración del panel de práctica ya validada. */
export type PracticeConfig = z.infer<typeof practiceConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultPracticeConfig: PracticeConfig = practiceConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parsePracticeConfig(source: Record<string, unknown> = {}): PracticeConfig {
  const result = practiceConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración del panel de práctica inválida:\n${problems}`);
  }
  return result.data;
}
