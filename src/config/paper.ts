// Parámetros del modo papel (TB-35, docs/design/TB-35-modo-papel.md, sección "Configuración"), validados con Zod.
// Los de Telegram (zona horaria, horas sin sonido, reintentos) llegan con TB-13 en `telegram.ts`.
import { z } from 'zod';

const positiveInt = z.number().int().positive();
/** El turno se renueva en cada cierre de 1h: tiene que durar al menos dos para no vencer entre una renovación y la siguiente. */
const MIN_LEASE_TTL_MS = 7_200_000;

/** Parámetros del modo papel. Los valores son iniciales; los tiempos se ajustan con lo que muestren los logs. */
export const paperConfigSchema = z.strictObject({
  /**
   * Caso normal: si a los `closeBarrierMs` (ms) todavía faltan velas del cierre T, se registra `close_barrier_timeout` y se sigue
   * esperando. Un cierre incompleto nunca se evalúa.
   */
  closeBarrierMs: positiveInt.default(3_000),
  /**
   * Tope largo (ms) para lo que tarda más: las velas de 4h y de 1d y la fila de funding del cobro. Si vence, se registra `close_incomplete`
   * y T no se evalúa; cuando llega lo que falta, el recálculo del cierre siguiente lo incluye y sus señales salen nuevas y atrasadas.
   */
  slowCloseBarrierMs: positiveInt.default(30_000),
  /** Espera (ms) entre dos reintentos de la fila de funding dentro de `slowCloseBarrierMs`. */
  fundingRetryMs: positiveInt.default(1_000),
  /** Espera (ms) entre reintentos de la fila de funding después de `slowCloseBarrierMs`, hasta una hora: el cierre sale apenas llega. */
  fundingLateRetryMs: positiveInt.default(10_000),
  /** Una señal registrada más tarde que esto (ms) después de T se marca como atrasada. */
  lateAfterMs: positiveInt.default(120_000),
  /** Un recálculo más lento que esto (ms) se registra como aviso. */
  replayWarnMs: positiveInt.default(3_000),
  /**
   * Vida (ms) del turno de la corrida (TB-38): una sola máquina escribe y notifica a la vez. Se renueva una vez por hora, en el cierre
   * de 1h; si la máquina cae, el turno vence solo a las 2 horas y otra puede retomar la corrida.
   */
  leaseTtlMs: positiveInt
    .refine((ms) => ms >= MIN_LEASE_TTL_MS, {
      message: 'leaseTtlMs tiene que ser al menos 7_200_000 (2 horas): el turno se renueva solo una vez por hora, en el cierre de 1h',
    })
    .default(MIN_LEASE_TTL_MS),
  /** Reintentos del arranque cuando la base no responde (TB-38): sin base no hay turno y el bot no arranca. Pasado el tope, termina con error. */
  dbStartRetries: positiveInt.default(8),
  /** Primera espera (ms) entre reintentos del arranque; se duplica en cada intento. */
  dbStartBaseDelayMs: positiveInt.default(2_000),
  /** Tope (ms) de la espera entre dos reintentos del arranque. Con los valores por defecto el arranque espera unos 4 minutos en total antes de rendirse. */
  dbStartMaxDelayMs: positiveInt.default(60_000),
  /** Solo `fixed` en papel: el capital es `backtest.fixedCapital`. La escalera llega con el modo real. */
  capitalMode: z.literal('fixed').default('fixed'),
});

/** Configuración del modo papel ya validada. */
export type PaperConfig = z.infer<typeof paperConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultPaperConfig: PaperConfig = paperConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parsePaperConfig(source: Record<string, unknown> = {}): PaperConfig {
  const result = paperConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración del modo papel inválida:\n${problems}`);
  }
  return result.data;
}
