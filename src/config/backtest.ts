// Parámetros del backtest (TB-16): capital, escalera de metas, candidatos a optimizar y criterios de aprobación.
// Validados con Zod, mismo modelo que `risk.ts`. Los costos de ejecución no están acá: salen de `risk` (comisión taker y deslizamiento) y de `grid` (comisión maker).
import { z } from 'zod';

/** Una etapa de la escalera: el depósito que se suma al entrar (la primera no lleva) y la meta de capital que la cierra. */
const ladderStageSchema = z.strictObject({
  /** USDT que el CEO deposita al entrar en la etapa; se suma al capital realizado. */
  deposit: z.number().nonnegative().optional(),
  /** Capital realizado (USDT) que, al alcanzarse, cierra la etapa. */
  target: z.number().positive(),
});

/** Etapa de la escalera ya validada. */
export type LadderStage = z.infer<typeof ladderStageSchema>;

/** Parámetros del backtest. Los valores son iniciales. */
export const backtestConfigSchema = z
  .strictObject({
    /** Fracción más vieja del período que se usa para elegir parámetros; el resto es la validación. */
    optimizationFraction: z.number().gt(0).lt(1).default(0.7),
    /** Take profit del DCA (fracción) que se compara en la optimización. */
    dcaTakeProfitCandidates: z.array(z.number().positive().max(1)).min(1).default([0.01, 0.015, 0.02, 0.03]),
    /** Velas de 4h del rango del Grid que se comparan en la optimización (cada una dentro de 30 a 50, como `grid.rangeCandles`). */
    gridRangeCandidates: z.array(z.number().int().min(30).max(50)).min(1).default([30, 40, 50]),
    /** Capital (USDT) de la corrida fija y de la primera etapa de la escalera. */
    fixedCapital: z.number().positive().default(20),
    /**
     * Escalera de `docs/risk-and-goals.md`: la etapa 1 arranca con `fixedCapital` y termina al llegar a su `target`.
     * Al llegar, se entra en la siguiente (capital realizado + su `deposit`). Al cumplir la última, la corrida termina (`goal_reached`).
     */
    ladderStages: z
      .array(ladderStageSchema)
      .min(1)
      .default([{ target: 25 }, { deposit: 15, target: 50 }]),
    /** Multiplicador de comisiones y deslizamiento en la corrida de costos ×2. */
    stressCostMultiplier: z.number().gt(1).default(2),
    /** Por debajo de esta cantidad de operaciones, "sin significancia" y `lowSample`. */
    minTradesForSignificance: z.number().int().positive().default(30),
    /** Operaciones mínimas (optimización + validación) para aprobar una estrategia (criterio de TB-16). */
    minTradesForApproval: z.number().int().positive().default(100),
    /** Drawdown máximo (fracción) permitido para aprobar (criterio de TB-16; distinto de `risk.stageDrawdownPause`, aunque valga lo mismo). */
    maxDrawdownForApproval: z.number().gt(0).max(1).default(0.3),
    /** Carpeta de los JSON del backtest (ignorada por git). */
    outputDir: z.string().min(1).default('data/backtest'),
  })
  .refine((c) => c.ladderStages.every((stage, i) => i === 0 || stage.target > (c.ladderStages[i - 1]?.target ?? 0)), {
    message: 'las metas de ladderStages tienen que ser crecientes',
    path: ['ladderStages'],
  })
  .refine((c) => (c.ladderStages[0]?.target ?? 0) > c.fixedCapital, {
    message: 'la meta de la primera etapa tiene que superar fixedCapital',
    path: ['ladderStages'],
  });

/** Configuración del backtest ya validada. */
export type BacktestConfig = z.infer<typeof backtestConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultBacktestConfig: BacktestConfig = backtestConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parseBacktestConfig(source: Record<string, unknown> = {}): BacktestConfig {
  const result = backtestConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración del backtest inválida:\n${problems}`);
  }
  return result.data;
}
