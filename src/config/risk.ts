// Parámetros de riesgo: tamaño de posición y apalancamiento (TB-11), reglas de rechazo y límites diarios (TB-12),
// ver docs/risk-and-goals.md. Validados con Zod.
import { z } from 'zod';

/** Parámetros de riesgo. Todos los valores son iniciales y se ajustan con el backtest. */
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
  /**
   * Deslizamiento (slippage) por operación a mercado (0.0005 = 0,05%), siempre en contra: en la entrada a
   * mercado (la base del DCA) y en el stop. En el peor caso del Grid y del DCA se suma a la pérdida.
   */
  slippageRate: z.number().nonnegative().max(0.01).default(0.0005),
  /**
   * Relación mínima ganancia/riesgo (take profit ÷ stop) de una señal con un solo take profit y stop.
   * No se aplica al Grid ni al DCA: ganan por % de aciertos y su conveniencia la decide la expectativa (TB-16).
   * Tope duro: no puede bajar de 1.
   */
  minRewardRisk: z.number().min(1).default(2),
  /**
   * Pérdida máxima del peor caso como fracción del capital (0.05 = 5%). Red de seguridad: el Grid y el DCA
   * ya achican su plan a ese tope. Tope duro: 0.05.
   */
  maxWorstCaseLossPct: z.number().positive().max(0.05).default(0.05),
  /**
   * Operaciones abiertas permitidas a la vez, con cualquier capital (TB-27): cuenta un bot de Binance o una
   * operación directa a mano. Tope duro: 1; no se puede subir.
   */
  maxOpenPositions: z.number().int().min(1).max(1).default(1),
  /** Pérdidas seguidas en el día UTC a partir de las cuales no salen más señales hasta el día UTC siguiente. */
  maxConsecutiveLossesPerDay: z.number().int().min(1).default(2),
  /**
   * Pérdida neta del día UTC (fracción del capital a las 00:00 UTC, 0.03 = 3%) a partir de la cual no salen más
   * señales hasta el día siguiente. Opcional y sin valor por defecto: sin el campo la regla está apagada, y así
   * `defaultRiskConfig` (y el hash de configuración del papel) no cambian. La usa el backtest de la tendencia de 1h (TB-43).
   * Tope duro: 0.05.
   */
  maxDailyLossPct: z.number().positive().max(0.05).optional(),
  /**
   * Caída del capital respecto del inicio de la etapa (0.3 = 30%) que pausa todo. La pausa no se levanta sola:
   * al dispararse, `evaluateSignal` devuelve `pause: true` y quien la llama (tracking/) persiste `paused = true`;
   * solo el CEO lo vuelve a `false`. Tope duro: 0.3 (se puede bajar, no subir).
   */
  stageDrawdownPause: z.number().positive().max(0.3).default(0.3),
  /** Se rechaza si comisiones + funding superan esta fracción de la ganancia esperada (0.2 = 20%). */
  maxCostToProfitRatio: z.number().positive().max(1).default(0.2),
  /**
   * Fracción de las órdenes de un lado del Grid que se supone llena para estimar el funding (0.5 = la mitad,
   * redondeada hacia arriba): exposición probable, no el peor caso.
   */
  gridFundingSideFraction: z.number().positive().max(1).default(0.5),
  /** Cobros de funding que se estiman mientras dura el bot (Binance cobra cada 8 h: 3 son un día). */
  fundingPeriodsEstimate: z.number().int().positive().default(3),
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
