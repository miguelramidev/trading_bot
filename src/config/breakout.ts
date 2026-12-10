// Parámetros de la estrategia de breakout de tendencia operado a mano (TB-33, docs/strategy.md), validados con Zod.
import { z } from 'zod';

const positiveInt = z.number().int().positive();

/** Parámetros del breakout de tendencia. Cambiar cualquiera de estos valores es una variante del protocolo de TB-29. */
export const breakoutConfigSchema = z
  .strictObject({
  /**
   * Interruptor del breakout. `false` = archivado (TB-34, muestra insuficiente): `advise` no arma plan y el bot no emite señales
   * de breakout. El código sigue y el backtest lo puede estudiar con `--strategy breakout`. Se reabre solo con datos nuevos
   * (docs/strategy.md, sección "Breakout de tendencia").
   */
  enabled: z.boolean().default(false),
  /**
   * Temporalidad de la señal: `4h` o `1d`. Es la variante de TB-33; el backtest la cambia con `--breakout-timeframe`.
   * Por defecto 1d: el 4h se descartó en TB-34 (expectativa negativa, -0,028 R); el 1d quedó archivado.
   */
  timeframe: z.enum(['4h', '1d']).default('1d'),
  /** Velas del canal de entrada (Donchian), sin incluir la vela de la señal. 20 es el valor clásico. */
  channelCandles: positiveInt.default(20),
  /** Período del ATR de la temporalidad de la señal (el mismo que usa el resto del proyecto). */
  atrPeriod: positiveInt.default(14),
  /**
   * Velas con las que se calienta el ATR (suavizado de Wilder): `planBreakout` recorta a una ventana fija de
   * `max(channelCandles, atrWarmupCandles) + 1` velas, así el ATR (y el stop) no dependen de cuánta historia reciba quien llama,
   * y el backtest y el bot en vivo dan lo mismo. Tiene que ser mayor o igual que `atrPeriod`. Con menos velas: `insufficient_candles`.
   */
  atrWarmupCandles: positiveInt.default(100),
  /** Distancia del stop a la entrada, en ATR (el valor de la tabla de costos de docs/research/TB-26-estrategias-capital-chico.md). */
  stopAtrMultiple: z.number().positive().default(2),
  /**
   * Distancia del take profit en múltiplos de la del stop (2 = 2R). Tiene que ser mayor o igual que `minRewardRisk` de la
   * configuración de riesgo: ese chequeo cruzado lo hace `planBreakout` (`invalid_config`).
   */
  rewardRiskTarget: z.number().positive().default(2),
  /** Velas de la temporalidad durante las que vale la orden límite de entrada; después vence (1: 4 h a 4h, 24 h a 1d). */
  entryValidityCandles: positiveInt.default(1),
  })
  .refine((c) => c.atrWarmupCandles >= c.atrPeriod, {
    message: 'atrWarmupCandles tiene que ser mayor o igual que atrPeriod',
    path: ['atrWarmupCandles'],
  });

/** Configuración del breakout ya validada. */
export type BreakoutConfig = z.infer<typeof breakoutConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultBreakoutConfig: BreakoutConfig = breakoutConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parseBreakoutConfig(source: Record<string, unknown> = {}): BreakoutConfig {
  const result = breakoutConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración de breakout inválida:\n${problems}`);
  }
  return result.data;
}
