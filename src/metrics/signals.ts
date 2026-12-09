// Conteo de señales por resultado y por código de rechazo (TB-16). Función pura.
import type { SignalCounts, SignalEvent, SignalSummary } from './types.js';

const emptyCounts = (): SignalCounts => ({ emitted: 0, taken: 0, rejected: {} });

/** Suma un evento (con setup) al conteo: tomada, o rechazada con su código (`unknown` si faltara). */
function add(counts: SignalCounts, event: SignalEvent): SignalCounts {
  const emitted = counts.emitted + 1;
  if (event.outcome === 'taken') return { ...counts, emitted, taken: counts.taken + 1 };
  const code = event.code ?? 'unknown';
  return { ...counts, emitted, rejected: { ...counts.rejected, [code]: (counts.rejected[code] ?? 0) + 1 } };
}

/**
 * Cuenta cada evaluación con setup (una por vela): `emitted` = tomadas + rechazadas. `skipped_gap` no es señal: va
 * aparte en `skippedGap`. Se informa el total y por estrategia.
 */
export function countSignals(events: readonly SignalEvent[]): SignalSummary {
  let total = emptyCounts();
  let skippedGap = 0;
  const byStrategy: Record<string, SignalCounts> = {};
  for (const event of events) {
    if (event.outcome === 'skipped_gap') {
      skippedGap += 1;
      continue;
    }
    total = add(total, event);
    byStrategy[event.strategy] = add(byStrategy[event.strategy] ?? emptyCounts(), event);
  }
  return { ...total, byStrategy, skippedGap };
}
