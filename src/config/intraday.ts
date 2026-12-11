// Reglas comunes de TB-40 para las estrategias intradía de 1h (tendencia y grid de 1h): riesgo propio y franja horaria informativa.
// Las dos usan exactamente las mismas (TB-45 las va a combinar en un límite diario común). Validadas con Zod.
import { z } from 'zod';
import { riskConfigSchema } from './risk.js';

/**
 * Valores de riesgo propios de las estrategias intradía: solo los que cambian respecto de `defaultRiskConfig` (el DCA y el papel
 * no se tocan). El resto (comisión taker, deslizamiento, `minRewardRisk`, `maxCostToProfitRatio`, etc.) queda con los por defecto.
 */
export const intradayRiskOverrides = {
  /** 1% del capital por operación. */
  riskPerTrade: 0.01,
  /** 3 pérdidas seguidas en el día UTC bloquean el resto del día. */
  maxConsecutiveLossesPerDay: 3,
  /** Pérdida neta del día UTC de 3% del capital a las 00:00 UTC bloquea el resto del día. */
  maxDailyLossPct: 0.03,
  /** Apalancamiento máximo 5x. */
  maxLeverage: 5,
} as const;

/** Completa el riesgo con los valores propios intradía; lo que el usuario pase manda, y pasa por los topes duros de `riskConfigSchema`. */
export const intradayRiskSchema = z.preprocess(
  (value) => {
    if (value === undefined) return { ...intradayRiskOverrides };
    // Un objeto se combina con los valores propios; cualquier otro valor pasa tal cual para que `riskConfigSchema` lo rechace.
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return { ...intradayRiskOverrides, ...value };
    return value;
  },
  riskConfigSchema,
);

/** Franja horaria informativa del CEO: no filtra operaciones, solo marca `inSchedule` en el contexto. */
export const scheduleSchema = z
  .strictObject({
    /** Zona horaria IANA en la que se lee la franja. */
    timeZone: z.string().min(1).default('America/Asuncion'),
    /** Hora de inicio, incluida (0 a 23). */
    fromHour: z.number().int().min(0).max(23).default(9),
    /** Hora de fin, excluida (1 a 24). */
    toHour: z.number().int().min(1).max(24).default(23),
  })
  .refine((s) => s.fromHour < s.toHour, { message: 'fromHour tiene que ser menor que toHour', path: ['fromHour'] })
  .default({ timeZone: 'America/Asuncion', fromHour: 9, toHour: 23 });
