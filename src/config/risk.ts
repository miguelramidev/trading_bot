// Parámetros de riesgo del tamaño de posición y el apalancamiento (docs/risk-and-goals.md, TB-11), validados con Zod.
import { z } from 'zod';

/** Parámetros de tamaño y apalancamiento. Todos los valores son iniciales y se ajustan con el backtest. */
export const riskConfigSchema = z.strictObject({
  /**
   * Fracción del capital que se arriesga por operación si toca el stop, comisiones incluidas (0.02 = 2%).
   * Tope duro: 0.05 (el 5% es el tope de pérdida de TB-12); no se puede configurar más.
   */
  riskPerTrade: z.number().positive().max(0.05).default(0.02),
  /**
   * Apalancamiento máximo permitido (entero). Si la operación necesita más, se rechaza.
   * Tope duro: 5x; se puede bajar, no subir.
   */
  maxLeverage: z.number().int().min(1).max(5).default(5),
  /** Comisión taker de Binance Futures por lado (0.0005 = 0,05%). Se cobra en la entrada y en la salida por stop. */
  takerFeeRate: z.number().nonnegative().max(0.01).default(0.0005),
  /**
   * Margen de mantenimiento para calcular la liquidación en margen aislado (0.01 = 1%). El valor por
   * defecto es conservador; la fórmula es la exacta de aislado, sin escalones por tramo. El margen
   * real de Binance depende del tramo del par y pide API key.
   */
  maintenanceMarginRate: z.number().nonnegative().max(0.5).default(0.01),
  /**
   * Veces la distancia entrada→stop que debe haber como mínimo entre la entrada y la liquidación.
   * Tope duro: no puede bajar de 2.
   */
  minLiqToStopRatio: z.number().min(2).default(2),
});

/** Configuración de riesgo ya validada. */
export type RiskConfig = z.infer<typeof riskConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultRiskConfig: RiskConfig = riskConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parseRiskConfig(source: Record<string, unknown> = {}): RiskConfig {
  const result = riskConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración de riesgo inválida:\n${problems}`);
  }
  return result.data;
}
