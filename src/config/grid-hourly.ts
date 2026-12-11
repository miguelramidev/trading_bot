// Parámetros del grid de 1h (TB-40/TB-44, hipótesis docs/validation/hypotheses/TB-40-tendencia-y-grid-btc.md), con su riesgo propio, validados con Zod.
// No toca `grid.ts`: el Grid de 4h y el hash del papel no cambian. Los valores de los niveles repiten los de `grid.ts` a propósito:
// si mañana alguien cambia el Grid de 4h, el grid de 1h no debe cambiar en silencio. Lo que se comparte es la regla (`levels.ts`).
import { z } from 'zod';
import { intradayRiskSchema, scheduleSchema } from './intraday.js';

const positiveInt = z.number().int().positive();

/** Parámetros del grid de 1h. Cambiar cualquiera de estos valores es una variante del protocolo de validación. */
export const gridHourlyConfigSchema = z
  .strictObject({
    /** Velas de 1h del rango, la de la decisión incluida. Solo 24 o 48 (variantes de la hipótesis). El backtest lo cambia con `--grid-window`. */
    rangeCandles: z.union([z.literal(24), z.literal(48)]).default(24),
    /** Ancho mínimo del rango, `(techo − piso) ÷ piso` (0.015 = 1,5%), extremo incluido. */
    minRangeWidth: z.number().positive().default(0.015),
    /** Ancho máximo del rango, `(techo − piso) ÷ piso` (0.06 = 6%), extremo incluido. */
    maxRangeWidth: z.number().positive().default(0.06),
    /** Capital del grid como fracción del capital realizado al abrir (1 = todo). */
    capitalFraction: z.number().positive().max(1).default(1),
    /** Stop: PnL total del grid ≤ −esta fracción del capital del grid. También es el 1R. */
    stopLossPct: z.number().positive().default(0.015),
    /** Take profit: PnL total del grid ≥ esta fracción del capital del grid. */
    takeProfitPct: z.number().positive().default(0.03),
    /** Separación mínima entre grillas como fracción del techo (0.004 = 0,40%): paso ÷ techo. */
    minGridSpacing: z.number().positive().max(0.1).default(0.004),
    /** Cantidad máxima de grillas. */
    maxGrids: positiveInt.default(50),
    /** Cantidad mínima de grillas; por debajo se descarta. */
    minGrids: positiveInt.min(2).default(4),
    /** La ganancia por grilla en el techo, neta de comisión, tiene que superar este múltiplo de la comisión maker. */
    minProfitToFeeRatio: z.number().positive().default(2),
    /** Comisión maker de las órdenes de la grilla (0.0002 = 0,02%). */
    makerFeeRate: z.number().nonnegative().max(0.01).default(0.0002),
    /** Período del ATR de 1h del contexto de cada grid (solo informativo, no decide nada). */
    atrPeriod: positiveInt.default(14),
    /** Riesgo propio (ver `intradayRiskOverrides`); se completa con `defaultRiskConfig` y respeta sus topes duros. */
    risk: intradayRiskSchema,
    /** Capital inicial del backtest, en USDT (compuesto, sin escalera ni pausa). */
    initialCapital: z.number().positive().default(100),
    /** Profit factor (en USDT) mínimo para aprobar, criterio de la hipótesis. */
    minProfitFactor: z.number().positive().default(1.3),
    /** Franja horaria informativa del CEO: no filtra grids, solo marca `inSchedule` en el contexto. */
    schedule: scheduleSchema,
  })
  .refine((c) => c.minRangeWidth < c.maxRangeWidth, {
    message: 'minRangeWidth tiene que ser menor que maxRangeWidth',
    path: ['minRangeWidth'],
  })
  .refine((c) => c.minGrids <= c.maxGrids, {
    message: 'minGrids no puede ser mayor que maxGrids',
    path: ['minGrids'],
  });

/** Configuración del grid de 1h ya validada. */
export type GridHourlyConfig = z.infer<typeof gridHourlyConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultGridHourlyConfig: GridHourlyConfig = gridHourlyConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parseGridHourlyConfig(source: Record<string, unknown> = {}): GridHourlyConfig {
  const result = gridHourlyConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración del grid de 1h inválida:\n${problems}`);
  }
  return result.data;
}
