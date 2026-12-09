// Parámetros del asesor de Futures Grid neutral (docs/strategy.md, sección 2, TB-8), validados con Zod.
import { z } from 'zod';

const positiveInt = z.number().int().positive();

/** Parámetros del Futures Grid neutral. Todos los valores son iniciales y se ajustan con el backtest. */
export const gridConfigSchema = z
  .strictObject({
    /**
     * Interruptor del Grid. `false` = pausado (TB-28): `advise` no arma plan y el bot no emite señales de Grid.
     * El código sigue y el backtest lo puede estudiar pasando `enabled: true`. Se reabre solo con evidencia neta de costos
     * (docs/strategy.md, sección 2).
     */
    enabled: z.boolean().default(false),
    /** Velas de 4h cerradas con las que se mide el rango (máximo y mínimo). Permitido: 30 a 50. */
    rangeCandles: z.number().int().min(30).max(50).default(40),
    /** Separación mínima entre grillas como fracción del techo del rango (0.004 = 0,40%): paso ÷ techo. */
    minGridSpacing: z.number().positive().max(0.1).default(0.004),
    /** Cantidad mínima de grillas; por debajo se rechaza. */
    minGrids: positiveInt.min(2).default(4),
    /** Cantidad máxima de grillas. */
    maxGrids: positiveInt.default(50),
    /** Se rechaza si |funding| por período es igual o mayor a esto (0.0005 = 0,05%). */
    maxAbsFundingRate: z.number().positive().max(0.01).default(0.0005),
    /** Período del ATR con el que se ponen los stops. */
    atrPeriod: positiveInt.default(14),
    /** Cuántos ATR por fuera de cada extremo del rango van el stop bottom y el stop top. */
    stopAtrMultiple: z.number().positive().default(1),
    /**
     * Presupuesto del peor caso (el precio cruza todo el rango hasta un stop con todas las órdenes de
     * ese lado llenas) como fracción del capital. Es el `riskPerTrade` que se le pasa a TB-11.
     * Tope duro: 0.05 (el 5% es el tope de pérdida de TB-12).
     */
    worstCaseLossBudget: z.number().positive().max(0.05).default(0.05),
    /** Comisión maker por lado que cobra el bot grid (0.0002 = 0,02%); se usa en la ganancia por grilla. */
    makerFeeRate: z.number().nonnegative().max(0.01).default(0.0002),
    /** La ganancia por grilla, neta de comisión, tiene que superar este múltiplo de la comisión maker. */
    minProfitToFeeRatio: z.number().positive().default(2),
    /** Período del ADX con el que se decide recomendar cerrar. */
    adxPeriod: positiveInt.default(14),
    /** Se recomienda cerrar si el ADX de 4h supera este valor (empezó una tendencia). */
    closeAdxMin: z.number().positive().max(100).default(25),
  })
  .refine((c) => c.minGrids <= c.maxGrids, {
    message: 'minGrids no puede ser mayor que maxGrids',
    path: ['minGrids'],
  });

/** Configuración del grid ya validada. */
export type GridConfig = z.infer<typeof gridConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultGridConfig: GridConfig = gridConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parseGridConfig(source: Record<string, unknown> = {}): GridConfig {
  const result = gridConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración de grid inválida:\n${problems}`);
  }
  return result.data;
}
