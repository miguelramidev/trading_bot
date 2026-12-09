// Prueba el conteo de señales (TB-16): tomadas, rechazos por código, por estrategia y huecos de velas saltados.
import { describe, expect, it } from 'vitest';
import { countSignals } from './signals.js';
import type { SignalEvent } from './types.js';

const ev = (over: Partial<SignalEvent> & Pick<SignalEvent, 'outcome'>): SignalEvent => ({
  t: 0,
  strategy: 'grid',
  symbol: 'SOLUSDT',
  ...over,
});

describe('countSignals', () => {
  it('con eventos vacíos devuelve todo en cero', () => {
    expect(countSignals([])).toEqual({ emitted: 0, taken: 0, rejected: {}, byStrategy: {}, skippedGap: 0 });
  });

  it('cuenta tomadas y rechazos por código, total y por estrategia', () => {
    const s = countSignals([
      ev({ outcome: 'taken' }),
      ev({ outcome: 'strategy_rejected', code: 'grid:min_notional_per_grid' }),
      ev({ outcome: 'strategy_rejected', code: 'grid:min_notional_per_grid' }),
      ev({ outcome: 'risk_rejected', code: 'risk:max_open_bots', strategy: 'dca' }),
      ev({ outcome: 'taken', strategy: 'dca' }),
      ev({ outcome: 'taken', strategy: 'dca' }),
    ]);
    expect(s.emitted).toBe(6);
    expect(s.taken).toBe(3);
    expect(s.rejected).toEqual({ 'grid:min_notional_per_grid': 2, 'risk:max_open_bots': 1 });
    expect(s.byStrategy.grid).toEqual({ emitted: 3, taken: 1, rejected: { 'grid:min_notional_per_grid': 2 } });
    expect(s.byStrategy.dca).toEqual({ emitted: 3, taken: 2, rejected: { 'risk:max_open_bots': 1 } });
    expect(s.skippedGap).toBe(0);
  });

  it('cuenta skipped_gap aparte y no como señal ni como estrategia', () => {
    const s = countSignals([
      ev({ outcome: 'skipped_gap', strategy: 'dca' }),
      ev({ outcome: 'skipped_gap' }),
      ev({ outcome: 'taken' }),
    ]);
    expect(s.skippedGap).toBe(2);
    expect(s.emitted).toBe(1);
    expect(s.taken).toBe(1);
    expect(s.rejected).toEqual({});
    expect(Object.keys(s.byStrategy)).toEqual(['grid']);
  });

  it('agrupa un rechazo sin code bajo unknown', () => {
    const s = countSignals([ev({ outcome: 'risk_rejected' }), ev({ outcome: 'strategy_rejected' })]);
    expect(s.emitted).toBe(2);
    expect(s.rejected).toEqual({ unknown: 2 });
    expect(s.byStrategy.grid?.rejected).toEqual({ unknown: 2 });
  });

  it('no muta los eventos de entrada', () => {
    const events = [ev({ outcome: 'taken' })];
    const snapshot = JSON.stringify(events);
    countSignals(events);
    expect(JSON.stringify(events)).toBe(snapshot);
  });
});
