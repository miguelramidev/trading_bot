// Parámetros de la estrategia de tendencia de 1h con retroceso (TB-40/TB-43, hipótesis docs/validation/hypotheses/TB-40-tendencia-y-grid-btc.md),
// con su riesgo propio, validados con Zod. No confundir con `trend.ts` (tendencia diaria, Donchian).
import { z } from 'zod';
import { intradayRiskOverrides, intradayRiskSchema, scheduleSchema } from './intraday.js';
import { parseRiskConfig } from './risk.js';

const positiveInt = z.number().int().positive();

/** Valores de riesgo propios de la tendencia de 1h: son los intradía comunes de TB-40 (`intraday.ts`), con el mismo nombre de siempre. */
export const trendRiskOverrides = intradayRiskOverrides;

/** Parámetros de la tendencia de 1h. Cambiar cualquiera de estos valores es una variante del protocolo de validación. */
export const trendPullbackConfigSchema = z
  .strictObject({
    /** Modo del stop: `atr` es la variante A (`stopAtrMultiple` ATR) y `swing` la B (último pivote confirmado). El backtest lo cambia con `--trend-variant`. */
    stopMode: z.enum(['atr', 'swing']).default('atr'),
    /** Período del RSI de Wilder sobre velas de 15m. */
    rsiPeriod: positiveInt.default(14),
    /** Nivel del RSI cuyo cruce hacia arriba da la entrada larga. */
    rsiLongLevel: z.number().min(0).max(100).default(40),
    /** Nivel del RSI cuyo cruce hacia abajo da la entrada corta. */
    rsiShortLevel: z.number().min(0).max(100).default(60),
    /** Período del ATR sobre velas de 15m (variante A y contexto). */
    atrPeriod: positiveInt.default(14),
    /** Distancia del stop a la entrada, en ATR (variante A). */
    stopAtrMultiple: z.number().positive().default(2),
    /** Velas a cada lado de un pivote de swing (variante B). */
    swingSideCandles: positiveInt.default(2),
    /**
     * Distancia del objetivo en múltiplos de la del stop (2 = 2R). Tiene que ser mayor o igual que `risk.minRewardRisk`: ese
     * chequeo cruzado lo hace `planTrendPullback` (`invalid_config`).
     */
    rewardRiskTarget: z.number().positive().default(2),
    /**
     * Velas de 15m de la ventana fija: `planTrendPullback` usa solo las últimas, así RSI, ATR y pivotes no dependen de cuánta
     * historia reciba quien llama (backtest y papel dan lo mismo). Los pivotes se buscan dentro de ella. Con 200 el error del
     * suavizado de Wilder es menor a 1e-6. Tiene que ser mayor o igual que 10 × `max(rsiPeriod, atrPeriod)`.
     */
    entryWindowCandles: positiveInt.default(200),
    /** Riesgo propio de la estrategia (ver `trendRiskOverrides`); se completa con `defaultRiskConfig` y respeta sus topes duros. */
    risk: intradayRiskSchema,
    /** Capital inicial del backtest, en USDT (compuesto, sin escalera ni pausa). */
    initialCapital: z.number().positive().default(100),
    /** Profit factor (en USDT) mínimo para aprobar, criterio de la hipótesis. */
    minProfitFactor: z.number().positive().default(1.3),
    /** Días de velas de 15m para el percentil del ATR del contexto de cada operación (solo informativo, no decide nada). */
    atrPercentileDays: positiveInt.default(30),
    /** Franja horaria informativa del CEO: no filtra operaciones, solo marca `inSchedule` en el contexto. */
    schedule: scheduleSchema,
  })
  .refine((c) => c.entryWindowCandles >= 10 * Math.max(c.rsiPeriod, c.atrPeriod), {
    message: 'entryWindowCandles tiene que ser mayor o igual que 10 × max(rsiPeriod, atrPeriod)',
    path: ['entryWindowCandles'],
  });

/** Configuración de la tendencia de 1h ya validada. */
export type TrendPullbackConfig = z.infer<typeof trendPullbackConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultTrendPullbackConfig: TrendPullbackConfig = trendPullbackConfigSchema.parse({});

/** Riesgo propio de la tendencia ya validado con `parseRiskConfig` (mismos topes duros que el resto). */
export const trendRiskConfig = parseRiskConfig(trendRiskOverrides);

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parseTrendPullbackConfig(source: Record<string, unknown> = {}): TrendPullbackConfig {
  const result = trendPullbackConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración de la tendencia de 1h inválida:\n${problems}`);
  }
  return result.data;
}
