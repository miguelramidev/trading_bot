// Parámetros del régimen de 1h por ADX (TB-40/TB-43, hipótesis docs/validation/hypotheses/TB-40-tendencia-y-grid-btc.md), validados con Zod.
// Lo comparten la tendencia de 1h y, más adelante, el grid de 1h. No confundir con `regime.ts` (detector de 4h).
import { z } from 'zod';

const positiveInt = z.number().int().positive();

/** Parámetros del régimen de 1h. Cambiar cualquiera de estos valores es una variante del protocolo de validación. */
export const hourlyRegimeConfigSchema = z
  .strictObject({
    /** Período del ADX de Wilder sobre velas de 1h. */
    adxPeriod: positiveInt.default(14),
    /** ADX mayor o igual a este valor: régimen de tendencia (el ADX va de 0 a 100). */
    adxTrendMin: z.number().positive().max(100).default(25),
    /** ADX menor a este valor: régimen de grid. Entre este y `adxTrendMin` no hay régimen (`ninguno`). */
    adxRangeMax: z.number().positive().max(100).default(20),
    /** Período de la EMA rápida (EMA50) sobre el cierre. */
    emaFastPeriod: positiveInt.default(50),
    /** Período de la EMA lenta (EMA200) sobre el cierre. */
    emaSlowPeriod: positiveInt.default(200),
    /**
     * Velas de 1h de la ventana fija: `readHourlyTrend` usa solo las últimas, así el valor no depende de cuánta historia
     * reciba quien llama y el backtest y el papel dan lo mismo. Con 1000 (lo que carga el bot en vivo) el arranque de la
     * EMA200 pesa 0,03%. Tiene que ser mayor o igual que `emaSlowPeriod` × 4.
     */
    windowCandles: positiveInt.default(1000),
  })
  .refine((c) => c.adxRangeMax <= c.adxTrendMin, {
    message: 'adxRangeMax no puede ser mayor que adxTrendMin',
    path: ['adxRangeMax'],
  })
  .refine((c) => c.emaFastPeriod < c.emaSlowPeriod, {
    message: 'emaFastPeriod tiene que ser menor que emaSlowPeriod',
    path: ['emaFastPeriod'],
  })
  .refine((c) => c.windowCandles >= c.emaSlowPeriod * 4, {
    message: 'windowCandles tiene que ser mayor o igual que emaSlowPeriod × 4',
    path: ['windowCandles'],
  });

/** Configuración del régimen de 1h ya validada. */
export type HourlyRegimeConfig = z.infer<typeof hourlyRegimeConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultHourlyRegimeConfig: HourlyRegimeConfig = hourlyRegimeConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parseHourlyRegimeConfig(source: Record<string, unknown> = {}): HourlyRegimeConfig {
  const result = hourlyRegimeConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración del régimen de 1h inválida:\n${problems}`);
  }
  return result.data;
}
