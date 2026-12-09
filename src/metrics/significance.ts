// Significancia de la expectativa (TB-29): estadístico t del resultado por operación y cuántas operaciones harían falta para
// confirmar una ventaja. Funciones puras, las mismas para backtest, papel y real. Los parámetros (umbral, potencia) llegan por argumento.
import type { ClosedTrade } from './types.js';

/** Parámetros del cálculo (salen de `config/validation.ts`). */
export interface SignificanceOptions {
  /** t mínimo para hablar de ventaja real. */
  minTStatistic: number;
  /** z de la potencia estadística (0,84 = 80%). */
  powerZ: number;
  /** Desvío menor o igual que `Number.EPSILON · |media| · negligibleSpreadFactor` se trata como 0 (ruido de redondeo). */
  negligibleSpreadFactor: number;
  /** Operaciones mínimas para hablar de ventaja (sale de `config.backtest.minTradesForSignificance`). */
  minTrades: number;
}

/** Resultado de evaluar si la expectativa se distingue de cero. */
export interface Significance {
  n: number;
  /** Promedio del resultado por operación (en R). */
  mean: number;
  /** `mean / (desvío / √n)`; `null` con menos de 2 operaciones o desvío 0 (no se puede calcular). */
  t: number | null;
  /** `t > minTStatistic`, con al menos `minTrades` operaciones y al menos `tradesNeeded`. */
  conclusive: boolean;
  /** Operaciones totales necesarias para llegar a `minTStatistic` con la potencia pedida; `null` si `mean <= 0` o no hay desvío medible. */
  tradesNeeded: number | null;
}

/** Resultado por operación en R (neto / riesgo del plan); las operaciones sin riesgo positivo se ignoran, igual que en `expectancyR`. */
export function resultsInR(trades: readonly ClosedTrade[]): number[] {
  return trades.filter((t) => t.riskUsdt > 0).map((t) => t.netPnlUsdt / t.riskUsdt);
}

/** Desvío muestral (n − 1); `values` con al menos 2 elementos. */
function sampleStdDev(values: readonly number[], mean: number): number {
  const squares = values.reduce((acc, v) => acc + (v - mean) ** 2, 0);
  return Math.sqrt(squares / (values.length - 1));
}

const inconclusive = (n: number, mean: number): Significance => ({ n, mean, t: null, conclusive: false, tradesNeeded: null });

/**
 * Evalúa `values` (un resultado por operación): estadístico t, si supera el umbral y cuántas operaciones harían falta.
 * Casos borde: menos de 2 valores, valores no finitos o desvío 0 (o despreciable frente a la media) dan `t` y `tradesNeeded` en
 * `null` y no concluyente; con media <= 0 el `t` es <= 0 y `tradesNeeded` es `null` (no hay ventaja que confirmar).
 * Concluyente solo con t por encima del umbral, `n >= minTrades` y `n >= tradesNeeded`: con pocas operaciones un t alto no alcanza.
 */
export function assessSignificance(values: readonly number[], opts: SignificanceOptions): Significance {
  const n = values.length;
  const mean = n === 0 ? 0 : values.reduce((a, b) => a + b, 0) / n;
  const stdDev = n < 2 ? 0 : sampleStdDev(values, mean);
  if (!Number.isFinite(mean) || !Number.isFinite(stdDev)) return inconclusive(n, mean);
  if (stdDev <= Number.EPSILON * Math.abs(mean) * opts.negligibleSpreadFactor) return inconclusive(n, mean);
  const t = mean / (stdDev / Math.sqrt(n));
  const tradesNeeded = mean > 0 ? Math.ceil((opts.minTStatistic + opts.powerZ) ** 2 * (stdDev / mean) ** 2) : null;
  const conclusive = t > opts.minTStatistic && n >= opts.minTrades && tradesNeeded !== null && n >= tradesNeeded;
  return { n, mean, t, conclusive, tradesNeeded };
}
