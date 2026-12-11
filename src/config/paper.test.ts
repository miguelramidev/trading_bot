// Tests de la configuración del modo papel: valores por defecto y validación.
import { describe, expect, it } from 'vitest';
import { defaultPaperConfig, parsePaperConfig } from './paper.js';

describe('paperConfig', () => {
  it('trae los valores por defecto del diseño', () => {
    expect(defaultPaperConfig).toEqual({
      closeBarrierMs: 3000,
      slowCloseBarrierMs: 30000,
      fundingRetryMs: 1000,
      fundingLateRetryMs: 10000,
      lateAfterMs: 120000,
      replayWarnMs: 3000,
      leaseTtlMs: 7200000,
      dbStartRetries: 8,
      dbStartBaseDelayMs: 2000,
      dbStartMaxDelayMs: 60000,
      capitalMode: 'fixed',
    });
  });

  it('acepta valores propios y completa el resto', () => {
    expect(parsePaperConfig({ closeBarrierMs: 50 }).closeBarrierMs).toBe(50);
    expect(parsePaperConfig({ closeBarrierMs: 50 }).lateAfterMs).toBe(120000);
  });

  it.each([
    ['closeBarrierMs', 0],
    ['lateAfterMs', -1],
    ['replayWarnMs', 1.5],
    ['capitalMode', 'ladder'],
    ['extra', 1],
  ])('rechaza %s=%s nombrando el parámetro', (name, value) => {
    expect(() => parsePaperConfig({ [name]: value })).toThrow(/Configuración del modo papel inválida/);
  });
});
