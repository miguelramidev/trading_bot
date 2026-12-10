// Parámetros del asesor de Futures DCA (docs/strategy.md, sección 3, TB-7), validados con Zod.
import { z } from 'zod';

const positiveInt = z.number().int().positive();

/** Parámetros del asesor de Futures DCA. Todos los valores son iniciales y se ajustan con el backtest. */
export const dcaConfigSchema = z
  .strictObject({
    /** Período del ATR de 1h: da la separación entre órdenes (la orden k queda a k ATR de la entrada). */
    atrPeriod: positiveInt.default(14),
    /** Período de la EMA rápida de 1h (borde cercano de la zona de retroceso). */
    emaFastPeriod: positiveInt.default(20),
    /** Período de la EMA lenta de 1h (borde lejano de la zona de retroceso). */
    emaSlowPeriod: positiveInt.default(50),
    /** Período del RSI de 1h. */
    rsiPeriod: positiveInt.default(14),
    /** Long: el RSI tiene que estar entre este mínimo y el máximo (inclusive). */
    rsiLongMin: z.number().min(0).max(100).default(40),
    /** Long: RSI máximo. */
    rsiLongMax: z.number().min(0).max(100).default(50),
    /** Short: el RSI tiene que estar entre este mínimo y el máximo (inclusive). */
    rsiShortMin: z.number().min(0).max(100).default(50),
    /** Short: RSI máximo. */
    rsiShortMax: z.number().min(0).max(100).default(60),
    /** Velas de 1h (la de confirmación incluida) en las que se busca el toque de la zona EMA20-EMA50. */
    touchLookbackCandles: positiveInt.default(3),
    /**
     * Órdenes DCA mínimas después de la base (1 a 5). El asesor elige la mayor cantidad entre este mínimo y `maxDcaOrders` que
     * cumpla mínimos del par, presupuesto del peor caso y distancia al stop. Price Deviation Multiplier queda en 1: la orden k
     * queda a k ATR de la entrada. El mínimo de 1 es de Binance, confirmado por el CEO en la app: el bot Futures DCA no acepta
     * 0 órdenes DCA (si se pone 0, la app lo cambia a 1), así que un plan de solo base + stop + TP no se puede cargar.
     */
    minDcaOrders: z.number().int().min(1).max(5).default(2),
    /**
     * Órdenes DCA máximas (Max DCA Orders de Binance). De 1 a 5. El default es 2 fijas (mínimo = máximo = 2): TB-32 probó
     * 2 órdenes como la única variante con expectativa > 0 también con costos x2; el resultado es no concluyente y va a papel.
     * Si el capital no alcanza para 2, la señal se rechaza (no baja a 1).
     */
    maxDcaOrders: z.number().int().min(1).max(5).default(2),
    /**
     * DCA Order Amount Multiplier: cada orden DCA vale este múltiplo de la anterior (la primera, este
     * múltiplo de la base). Entre 1 y 1,5: tope duro 1,5, nunca 2x (eso es martingala).
     */
    amountMultiplier: z.number().min(1).max(1.5).default(1.5),
    /**
     * Take profit: movimiento de precio sobre el precio promedio, como fracción (0.015 = 1,5%).
     * Sin salida dinámica. El definitivo sale del backtest (1%, 1,5%, 2%, 3%).
     */
    takeProfitPct: z.number().positive().max(0.2).default(0.015),
    /**
     * Filtro de tendencia diaria (TB-32): el long entra solo con tendencia diaria alcista y el short solo con bajista
     * (`src/regime/daily-trend.ts`). Apagarlo (`false`) deja el DCA como antes de TB-32; sirve para correr la base del backtest
     * con el mismo código (`--daily-filter off`). En vivo va siempre encendido.
     */
    dailyTrendFilter: z.boolean().default(true),
    /**
     * Distancia mínima del stop a la entrada, como fracción del precio (0.03 = 3%). Si el stop de la regla (EMA de 4h o swing)
     * queda más cerca, se aleja hasta acá. Con riesgo fijo de 2% la posición sale más chica, pero los costos de entrada y salida
     * pesan a lo sumo ~7% del riesgo (docs/research/TB-26-estrategias-capital-chico.md). 0 desactiva el mínimo.
     */
    minStopDistancePct: z.number().min(0).max(0.2).default(0.03),
    /** Período de la EMA de 4h que se usa como uno de los dos candidatos a stop. */
    stopEmaPeriod: positiveInt.default(50),
    /** Velas de 4h cerradas para el último mínimo (long) o máximo (short): el otro candidato a stop. */
    swingCandles: positiveInt.default(10),
    /**
     * Margen mínimo, en ATR de 1h, entre la última orden DCA (n ATR) y el stop. Si el stop queda más
     * cerca, esa orden no se llenaría y esa cantidad de órdenes no sirve.
     */
    minStopBeyondLastDcaAtr: z.number().nonnegative().default(0.5),
    /**
     * Presupuesto del peor caso (todas las órdenes llenas y toca el stop), como fracción del capital.
     * Tope duro 0.05, el mismo de `riskPerTrade` en `src/config/risk.ts`.
     */
    worstCaseRiskPct: z.number().positive().max(0.05).default(0.05),
    /** Período del ADX de 4h que se muestra como dato de la señal. */
    adxPeriod: positiveInt.default(14),
    /** Se recomienda cerrar si el ADX de 4h baja de este valor (la tendencia se agotó). */
    closeAdxBelow: z.number().positive().max(100).default(20),
    /**
     * Decimales de fracción de `priceDeviation` y `stopLossPct` en el bloque "Configurar en Binance"
     * (4 = dos decimales de porcentaje, 0.0715 = 7,15%). Pendiente de confirmar en la app cuántos
     * decimales acepta; el plan se calcula desde los valores ya redondeados.
     */
    fieldPctDecimals: z.number().int().min(1).max(8).default(4),
    /** Velas de 1h mínimas para que EMA, RSI y ATR (suavizado de Wilder) ya estén estables. */
    minCandles1h: positiveInt.default(200),
    /** Velas de 4h mínimas para la EMA de stop, el ADX y el swing. */
    minCandles4h: positiveInt.default(60),
  })
  .refine((c) => c.emaFastPeriod < c.emaSlowPeriod, {
    message: 'emaFastPeriod tiene que ser menor que emaSlowPeriod',
    path: ['emaFastPeriod'],
  })
  .refine((c) => c.minDcaOrders <= c.maxDcaOrders, {
    message: 'minDcaOrders no puede ser mayor que maxDcaOrders',
    path: ['minDcaOrders'],
  })
  .refine((c) => c.rsiLongMin <= c.rsiLongMax, {
    message: 'rsiLongMin no puede ser mayor que rsiLongMax',
    path: ['rsiLongMin'],
  })
  .refine((c) => c.rsiShortMin <= c.rsiShortMax, {
    message: 'rsiShortMin no puede ser mayor que rsiShortMax',
    path: ['rsiShortMin'],
  });

/** Configuración del asesor ya validada. */
export type DcaConfig = z.infer<typeof dcaConfigSchema>;

/** Valores por defecto (documentados arriba). */
export const defaultDcaConfig: DcaConfig = dcaConfigSchema.parse({});

/**
 * Valida una configuración parcial y completa los valores que faltan con los por defecto.
 * @throws Error con un mensaje que lista cada parámetro inválido.
 */
export function parseDcaConfig(source: Record<string, unknown> = {}): DcaConfig {
  const result = dcaConfigSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuración de DCA inválida:\n${problems}`);
  }
  return result.data;
}
