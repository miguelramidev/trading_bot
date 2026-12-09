// Almacén de velas cerradas en memoria, una serie por par y temporalidad. Puro: sin red, reloj ni logs.
// Invariante de cada serie: ascendente, contigua (cada vela empieza donde termina la anterior) y sin duplicados.
import { INTERVAL_MS, type Candle, type SeriesKey } from '../exchange/types.js';

/** Resultado de `merge`: las velas que entraron y, si algo no encajó, el `openTime` que faltaba. */
export interface MergeResult {
  added: Candle[];
  /** `openTime` de la primera vela que falta (la siguiente a la última guardada), o null si no hubo hueco. */
  gapAt: number | null;
}

/** Almacén de series de velas. */
export interface CandleStore {
  /**
   * Agrega velas (ascendentes) a la serie. Una vela repetida o más vieja que la última se ignora.
   * Una vela que deja un hueco no se agrega, corta la fusión y devuelve `gapAt`.
   */
  merge(key: SeriesKey, candles: readonly Candle[]): MergeResult;
  /** Última vela de la serie, o undefined si está vacía. */
  last(key: SeriesKey): Candle | undefined;
  /** Copia de la serie, de la más vieja a la más nueva. */
  series(key: SeriesKey): Candle[];
  /** Vacía la serie (para recargarla entera). */
  clear(key: SeriesKey): void;
}

/** Identificador de texto de una serie (clave de los mapas internos). */
export function seriesId(key: SeriesKey): string {
  return `${key.symbol}|${key.interval}`;
}

/** Crea el almacén. `maxPerSeries` es el tope por serie: al pasarlo se descartan las más viejas. */
export function createCandleStore(maxPerSeries: number): CandleStore {
  const data = new Map<string, Candle[]>();

  function list(key: SeriesKey): Candle[] {
    const id = seriesId(key);
    let existing = data.get(id);
    if (existing === undefined) {
      existing = [];
      data.set(id, existing);
    }
    return existing;
  }

  return {
    merge(key, candles) {
      const stored = list(key);
      const added: Candle[] = [];
      let gapAt: number | null = null;
      for (const candle of candles) {
        const last = stored[stored.length - 1];
        if (last !== undefined) {
          if (candle.openTime <= last.openTime) continue;
          const expected = last.openTime + INTERVAL_MS[key.interval];
          if (candle.openTime !== expected) {
            gapAt = expected;
            break;
          }
        }
        stored.push(candle);
        added.push(candle);
      }
      if (stored.length > maxPerSeries) stored.splice(0, stored.length - maxPerSeries);
      return { added, gapAt };
    },
    last: (key) => list(key).at(-1),
    series: (key) => [...list(key)],
    clear: (key) => {
      list(key).length = 0;
    },
  };
}
