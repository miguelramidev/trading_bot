// Parámetros de la caché local de velas y de su descarga (TB-6), validados con Zod. Mismo modelo que market.ts.
import { z } from 'zod';

/** Parámetros de la caché de velas del backtest. */
export const candleCacheConfigSchema = z.strictObject({
  /** Archivo SQLite de la caché. Está en `data/`, ignorado por git; se crea solo si no existe. */
  dbPath: z.string().min(1).default('data/candles/candles.db'),
  /** Fecha mínima (AAAA-MM-DD, UTC) que acepta `--from`: el lanzamiento de los futuros USDⓈ-M. Antes no hay datos y un rango enorme recorrería millones de velas. */
  earliestFrom: z.iso.date().default('2019-09-01'),
  /** Velas por pedido de `getKlines` al descargar (Binance entrega hasta 1500; con 1000 el pedido pesa poco). */
  pageSize: z.number().int().positive().max(1500).default(1000),
  /** Filas por pedido de funding histórico al descargar (1000 es el máximo de Binance). */
  fundingPageSize: z.number().int().positive().max(1000).default(1000),
  /** Separación máxima (ms) entre dos cobros de funding seguidos antes de contarla como hueco: 8 h (el intervalo más largo) más 1 h de margen. */
  maxFundingGapMs: z.number().int().positive().default(9 * 60 * 60 * 1000),
});

/** Configuración de la caché ya validada. */
export type CandleCacheConfig = z.infer<typeof candleCacheConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultCandleCacheConfig: CandleCacheConfig = candleCacheConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parseCandleCacheConfig(source: Record<string, unknown> = {}): CandleCacheConfig {
  const result = candleCacheConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración de la caché de velas inválida:\n${problems}`);
  }
  return result.data;
}
