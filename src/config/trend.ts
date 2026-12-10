// Parámetros del filtro de tendencia diaria (docs/strategy.md, sección "Filtro de tendencia diaria"), validados con Zod.
import { z } from 'zod';

const positiveInt = z.number().int().positive();

/** Parámetros del filtro de tendencia diaria. Los valores son iniciales; cambiarlos cuenta como una variante del protocolo de TB-29. */
export const trendConfigSchema = z
  .strictObject({
    /**
     * Días del canal Donchian: el cierre diario se compara con el máximo y el mínimo de los N días anteriores. 50 es el valor de
     * Zarattini et al. (docs/research/TB-26-estrategias-capital-chico.md). Hacen falta N+1 velas para dar una lectura.
     */
    donchianPeriod: positiveInt.default(50),
    /**
     * Días de velas diarias que el backtest carga antes de `from`. El estado (alcista/bajista) dura hasta la ruptura contraria, así que
     * con poca historia el primer día del período podría dar `ninguna` aunque ya hubiera tendencia; 200 días (cuatro canales) lo asienta.
     */
    historyDays: positiveInt.default(200),
  })
  .refine((c) => c.historyDays > c.donchianPeriod, {
    message: 'historyDays tiene que ser mayor que donchianPeriod',
    path: ['historyDays'],
  });

/** Configuración del filtro de tendencia diaria ya validada. */
export type TrendConfig = z.infer<typeof trendConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultTrendConfig: TrendConfig = trendConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parseTrendConfig(source: Record<string, unknown> = {}): TrendConfig {
  const result = trendConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración de tendencia inválida:\n${problems}`);
  }
  return result.data;
}
