// Parámetros del detector de régimen (docs/strategy.md, sección 1), validados con Zod.
import { z } from 'zod';

const positiveInt = z.number().int().positive();

/** Parámetros del detector de régimen. Todos los valores son iniciales y se ajustan con el backtest. */
export const regimeConfigSchema = z
  .strictObject({
    /** Período del ADX. */
    adxPeriod: positiveInt.default(14),
    /** ADX por encima del cual hay tendencia (el ADX va de 0 a 100). */
    adxTrendMin: z.number().positive().max(100).default(25),
    /** ADX por debajo del cual el mercado es lateral (entre este y `adxTrendMin` es dudoso). */
    adxRangeMax: z.number().positive().max(100).default(20),
    /** Período de la EMA rápida (EMA50). */
    emaFastPeriod: positiveInt.default(50),
    /** Período de la EMA lenta (EMA200). */
    emaSlowPeriod: positiveInt.default(200),
    /** Período de las bandas de Bollinger. */
    bollingerPeriod: positiveInt.default(20),
    /** Desviaciones estándar de las bandas de Bollinger. */
    bollingerStdDevs: z.number().positive().default(2),
    /** Velas para la mediana del ancho de Bollinger (lateral = ancho por debajo de ella). */
    widthMedianWindow: positiveInt.default(100),
    /** Velas seguidas en el régimen nuevo para confirmar el cambio. */
    confirmCandles: positiveInt.default(2),
    /**
     * Velas mínimas antes de dar un régimen distinto de `dudoso`. La EMA200 arranca con la SMA de
     * las primeras 200 velas, así que su valor depende de cuántas velas previas se pasen; con 500
     * (las que carga el mercado al arrancar) el arranque ya casi no pesa y el resultado no
     * cambia según el largo de la serie. Quien llama debe pasar más de
     * `warmupCandles + confirmCandles - 1` velas para que pueda haber un confirmado (el bot usa 1000).
     */
    warmupCandles: positiveInt.default(500),
    /** Separación esperada entre velas consecutivas, en ms (4h). Una vela repetida o faltante se rechaza. */
    candleIntervalMs: positiveInt.default(4 * 60 * 60 * 1000),
  })
  .refine((c) => c.warmupCandles >= c.emaSlowPeriod, {
    message: 'warmupCandles no puede ser menor que emaSlowPeriod',
    path: ['warmupCandles'],
  })
  .refine((c) => c.adxRangeMax <= c.adxTrendMin, {
    message: 'adxRangeMax no puede ser mayor que adxTrendMin',
    path: ['adxRangeMax'],
  })
  .refine((c) => c.emaFastPeriod < c.emaSlowPeriod, {
    message: 'emaFastPeriod tiene que ser menor que emaSlowPeriod',
    path: ['emaFastPeriod'],
  });

/** Configuración del detector ya validada. */
export type RegimeConfig = z.infer<typeof regimeConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultRegimeConfig: RegimeConfig = regimeConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parseRegimeConfig(source: Record<string, unknown> = {}): RegimeConfig {
  const result = regimeConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración de régimen inválida:\n${problems}`);
  }
  return result.data;
}
