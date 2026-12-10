// Filtro de tendencia diaria (canal Donchian sobre velas de 1d cerradas): función pura, sin red, base, reloj ni logs.
// Lo usan el DCA ajustado (TB-32) y la estrategia de tendencia (TB-33); el backtest pide la lectura válida en un instante.
import { defaultTrendConfig, type TrendConfig } from '../config/trend.js';
import { INTERVAL_MS } from '../exchange/types.js';

/** Tendencia diaria de un par. */
export type DailyTrend = 'alcista' | 'bajista' | 'ninguna';

/** Vela diaria mínima (compatible con `Candle`). `openTime` es el 00:00 UTC del día, en ms. */
export interface DailyBar {
  openTime: number;
  high: number;
  low: number;
  close: number;
}

const DAY_MS = INTERVAL_MS['1d'];

/** Comprueba la entrada: valores finitos, `low <= close <= high` y `openTime` estrictamente creciente (un día faltante es válido, no uno repetido o desordenado). */
function validateBars(bars: readonly DailyBar[]): void {
  bars.forEach((bar, i) => {
    if (![bar.openTime, bar.high, bar.low, bar.close].every(Number.isFinite)) throw new RangeError(`vela diaria ${i}: valores no finitos`);
    if (bar.high < bar.low || bar.close > bar.high || bar.close < bar.low) throw new RangeError(`vela diaria ${i}: se exige low <= close <= high`);
    const previous = bars[i - 1];
    if (previous !== undefined && bar.openTime <= previous.openTime) throw new RangeError(`vela diaria ${i}: openTime repetido o desordenado`);
  });
}

/**
 * Tendencia al cierre de cada vela, en orden ascendente (una lectura por vela, alineada con `bars`).
 *
 * Para la vela `i` se miran los `donchianPeriod` días anteriores (`i − N` a `i − 1`, sin incluir el día `i`):
 * - cierre estrictamente mayor que el máximo de sus `high` -> `alcista`;
 * - cierre estrictamente menor que el mínimo de sus `low` -> `bajista`;
 * - si no hay ruptura, se mantiene la lectura de la vela anterior (`ninguna` mientras no haya habido ninguna).
 * Sin `donchianPeriod + 1` velas seguidas hacia atrás (inicio de la serie o un día faltante) la lectura es `ninguna`: un hueco
 * borra el estado y se empieza a contar de nuevo. Las velas tienen que ser cerradas: quien llama las filtra (ver `dailyTrendAt`).
 * @throws RangeError con el índice de la primera vela con valores no finitos, incoherente (`low <= close <= high`), repetida o desordenada.
 */
export function dailyTrendSeries(bars: readonly DailyBar[], config: TrendConfig = defaultTrendConfig): DailyTrend[] {
  validateBars(bars);
  const period = config.donchianPeriod;
  const result: DailyTrend[] = [];
  let state: DailyTrend = 'ninguna';
  let contiguous = 0; // velas seguidas (sin días faltantes) que terminan en la actual, contándola
  bars.forEach((bar, i) => {
    const previous = bars[i - 1];
    contiguous = previous !== undefined && bar.openTime - previous.openTime === DAY_MS ? contiguous + 1 : 1;
    if (contiguous <= period) {
      state = 'ninguna';
    } else {
      const window = bars.slice(i - period, i);
      const highest = Math.max(...window.map((b) => b.high));
      const lowest = Math.min(...window.map((b) => b.low));
      if (bar.close > highest) state = 'alcista';
      else if (bar.close < lowest) state = 'bajista';
    }
    result.push(state);
  });
  return result;
}

/** Índice de la última vela cerrada en `instantMs` (cierra cuando `openTime + 1 día <= instantMs`), o -1 si ninguna. `bars` ascendente. */
export function lastClosedDailyIndex(bars: readonly DailyBar[], instantMs: number): number {
  return bars.findLastIndex((bar) => bar.openTime + DAY_MS <= instantMs);
}

/**
 * Lectura válida en el instante `instantMs` (ms UTC): usa solo los días que ya cerraron. A las 00:00 UTC exactas el día anterior
 * cuenta (cerró justo ahora); el día en curso nunca entra, ni aunque `bars` lo traiga. Sin días cerrados da `ninguna`.
 */
export function dailyTrendAt(bars: readonly DailyBar[], instantMs: number, config: TrendConfig = defaultTrendConfig): DailyTrend {
  const last = lastClosedDailyIndex(bars, instantMs);
  return dailyTrendSeries(bars.slice(0, last + 1), config).at(-1) ?? 'ninguna';
}
