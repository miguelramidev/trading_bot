// Parámetros del protocolo de validación (TB-29): el umbral del estadístico t y la potencia con la que se calcula cuántas
// operaciones hacen falta. Validados con Zod, mismo modelo que `backtest.ts`. El protocolo completo está en `docs/backtest.md`.
import { z } from 'zod';

/** Parámetros del protocolo de validación. Los valores son iniciales. */
export const validationConfigSchema = z.strictObject({
  /**
   * t mínimo para hablar de ventaja real (Harvey, Liu y Zhu, RFS 2016: con tantas pruebas hechas en la literatura, t > 2 no alcanza).
   * Con t igual o menor, el informe dice "no concluyente".
   */
  minTStatistic: z.number().positive().default(3),
  /** z de la potencia estadística (0,84 = 80%) para estimar las operaciones necesarias: n ≈ (minTStatistic + powerZ)² · (σ/μ)². */
  powerZ: z.number().nonnegative().default(0.84),
  /** Un desvío menor o igual que `Number.EPSILON · |media| · este factor` se trata como 0: es ruido de redondeo, no dispersión real. */
  negligibleSpreadFactor: z.number().positive().default(100),
});

/** Configuración del protocolo de validación ya validada. */
export type ValidationConfig = z.infer<typeof validationConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultValidationConfig: ValidationConfig = validationConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parseValidationConfig(source: Record<string, unknown> = {}): ValidationConfig {
  const result = validationConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración de validación inválida:\n${problems}`);
  }
  return result.data;
}
