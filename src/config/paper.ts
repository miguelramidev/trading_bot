// Parámetros del modo papel (TB-35, docs/design/TB-35-modo-papel.md, sección "Configuración"), validados con Zod.
// Los de Telegram (zona horaria, horas sin sonido, reintentos) llegan con TB-13 en `telegram.ts`.
import { z } from 'zod';

const positiveInt = z.number().int().positive();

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
