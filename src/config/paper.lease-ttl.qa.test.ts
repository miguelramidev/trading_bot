// Prueba el piso de leaseTtlMs del modo papel (TB-38, M5): 7.199.999 falla con el mensaje del refine y 7.200.000 pasa.
import { describe, expect, it } from 'vitest';
import { parsePaperConfig } from './paper.js';

describe('leaseTtlMs (M5)', () => {
  it('7.199.999 falla con el mensaje del refine', () => {
    expect(() => parsePaperConfig({ leaseTtlMs: 7_199_999 })).toThrow(/leaseTtlMs tiene que ser al menos 7_200_000/);
  });

  it('7.200.000 pasa', () => {
    expect(parsePaperConfig({ leaseTtlMs: 7_200_000 }).leaseTtlMs).toBe(7_200_000);
  });

  it('un valor mayor pasa y 1 hora (el viejo valor corto) falla', () => {
    expect(parsePaperConfig({ leaseTtlMs: 10_000_000 }).leaseTtlMs).toBe(10_000_000);
    expect(() => parsePaperConfig({ leaseTtlMs: 3_600_000 })).toThrow(/al menos 7_200_000/);
  });

  it('cero, negativo y decimal fallan', () => {
    for (const bad of [0, -7_200_000, 7_200_000.5]) expect(() => parsePaperConfig({ leaseTtlMs: bad })).toThrow(/inválida/);
  });

  it('sin valor usa 7.200.000', () => {
    expect(parsePaperConfig({}).leaseTtlMs).toBe(7_200_000);
  });
});
