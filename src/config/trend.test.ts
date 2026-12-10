// Prueba la configuración del filtro de tendencia diaria: defaults, valores parciales y rechazo de valores inválidos.
import { describe, expect, it } from 'vitest';
import { defaultTrendConfig, parseTrendConfig } from './trend.js';

describe('parseTrendConfig', () => {
  it('con {} devuelve los valores por defecto documentados (canal de 50 días, 200 días de historia)', () => {
    expect(parseTrendConfig({})).toEqual({ donchianPeriod: 50, historyDays: 200 });
    expect(defaultTrendConfig).toEqual({ donchianPeriod: 50, historyDays: 200 });
  });

  it('acepta un valor parcial y completa el resto', () => {
    expect(parseTrendConfig({ donchianPeriod: 20 })).toEqual({ donchianPeriod: 20, historyDays: 200 });
  });

  it('rechaza una clave desconocida, períodos no enteros o no positivos', () => {
    expect(() => parseTrendConfig({ donchianPeriodo: 50 })).toThrow(/Configuración de tendencia inválida/);
    expect(() => parseTrendConfig({ donchianPeriod: 0 })).toThrow(/donchianPeriod/);
    expect(() => parseTrendConfig({ donchianPeriod: 2.5 })).toThrow(/donchianPeriod/);
  });

  it('historyDays tiene que ser mayor que donchianPeriod', () => {
    expect(() => parseTrendConfig({ donchianPeriod: 50, historyDays: 50 })).toThrow(/historyDays/);
    expect(() => parseTrendConfig({ donchianPeriod: 50, historyDays: 51 })).not.toThrow();
  });
});
