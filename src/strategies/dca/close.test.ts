// Prueba shouldCloseDca(side, reading, config): cierra con régimen lateral, con la tendencia contraria al lado
// o con ADX de 4h < 20 (19,9 cierra, 20 no); régimen dudoso con ADX sano no cierra pero lo dice; ADX NaN no cierra.
import { describe, expect, it } from 'vitest';
import { defaultDcaConfig } from '../../config/dca.js';
import type { Regime, RegimeReading } from '../../regime/detector.js';
import { shouldCloseDca } from './close.js';

function reading(confirmed: Regime, adxValue: number): RegimeReading {
  return {
    raw: confirmed,
    confirmed,
    values: { close: 100, emaFast: 101, emaSlow: 99, adx: adxValue, bbWidth: 0.05, bbWidthMedian: 0.05 },
  };
}

describe('shouldCloseDca', () => {
  it('cierra con ADX 19,9 en un long con tendencia alcista y dice el valor en el motivo', () => {
    const decision = shouldCloseDca('long', reading('tendencia_alcista', 19.9), defaultDcaConfig);
    expect(decision.close).toBe(true);
    expect(decision.reason).toContain('19.9');
  });

  it('el ADX del motivo se trunca a 2 decimales: 19,99 dice 19.99 y no 20.00', () => {
    const decision = shouldCloseDca('long', reading('tendencia_alcista', 19.99), defaultDcaConfig);
    expect(decision.close).toBe(true);
    expect(decision.reason).toContain('(19.99)');
    expect(shouldCloseDca('long', reading('tendencia_alcista', 19.999), defaultDcaConfig).reason).toContain('(19.99)');
  });

  it('no cierra con ADX exactamente 20', () => {
    expect(shouldCloseDca('long', reading('tendencia_alcista', 20), defaultDcaConfig).close).toBe(false);
  });

  it('cierra con ADX 19,9 en un short con tendencia bajista', () => {
    expect(shouldCloseDca('short', reading('tendencia_bajista', 19.9), defaultDcaConfig).close).toBe(true);
  });

  it('no cierra con una tendencia a favor y fuerte (long ADX 35, short ADX 100)', () => {
    expect(shouldCloseDca('long', reading('tendencia_alcista', 35), defaultDcaConfig).close).toBe(false);
    expect(shouldCloseDca('short', reading('tendencia_bajista', 100), defaultDcaConfig).close).toBe(false);
  });

  it('cierra un long si el régimen giró a tendencia bajista aunque el ADX sea alto', () => {
    const decision = shouldCloseDca('long', reading('tendencia_bajista', 45), defaultDcaConfig);
    expect(decision.close).toBe(true);
    expect(decision.reason).toContain('contraria');
  });

  it('cierra un short si el régimen giró a tendencia alcista aunque el ADX sea alto', () => {
    const decision = shouldCloseDca('short', reading('tendencia_alcista', 45), defaultDcaConfig);
    expect(decision.close).toBe(true);
    expect(decision.reason).toContain('contraria');
  });

  it('cierra la tendencia contraria también con ADX NaN', () => {
    expect(shouldCloseDca('long', reading('tendencia_bajista', Number.NaN), defaultDcaConfig).close).toBe(true);
    expect(shouldCloseDca('short', reading('tendencia_alcista', Number.NaN), defaultDcaConfig).close).toBe(true);
  });

  it('cierra si el régimen confirmado es lateral, para long y short, aunque el ADX sea alto', () => {
    for (const side of ['long', 'short'] as const) {
      const decision = shouldCloseDca(side, reading('lateral', 45), defaultDcaConfig);
      expect(decision.close).toBe(true);
      expect(decision.reason).toContain('lateral');
    }
  });

  it('cierra en lateral aunque el ADX sea NaN', () => {
    expect(shouldCloseDca('long', reading('lateral', Number.NaN), defaultDcaConfig).close).toBe(true);
  });

  it('un ADX NaN en tendencia a favor no cierra', () => {
    expect(shouldCloseDca('long', reading('tendencia_alcista', Number.NaN), defaultDcaConfig).close).toBe(false);
    expect(shouldCloseDca('short', reading('tendencia_bajista', Number.NaN), defaultDcaConfig).close).toBe(false);
  });

  it('un régimen dudoso con ADX 25 no cierra y el motivo dice "dudoso"', () => {
    for (const side of ['long', 'short'] as const) {
      const decision = shouldCloseDca(side, reading('dudoso', 25), defaultDcaConfig);
      expect(decision.close).toBe(false);
      expect(decision.reason).toContain('dudoso');
    }
  });

  it('un régimen dudoso con ADX exactamente 20 no cierra y con 19,9 sí', () => {
    expect(shouldCloseDca('long', reading('dudoso', 20), defaultDcaConfig).close).toBe(false);
    expect(shouldCloseDca('long', reading('dudoso', 19.9), defaultDcaConfig).close).toBe(true);
  });

  it('un ADX en 0 cierra', () => {
    expect(shouldCloseDca('long', reading('tendencia_alcista', 0), defaultDcaConfig).close).toBe(true);
  });

  it('el umbral sale de la configuración', () => {
    const strict = { ...defaultDcaConfig, closeAdxBelow: 30 };
    expect(shouldCloseDca('long', reading('tendencia_alcista', 25), strict).close).toBe(true);
    expect(shouldCloseDca('long', reading('tendencia_alcista', 25), defaultDcaConfig).close).toBe(false);
  });

  it('no modifica la lectura que recibe', () => {
    const input = Object.freeze({ ...reading('tendencia_alcista', 19), values: Object.freeze({ ...reading('lateral', 19).values }) });
    expect(() => shouldCloseDca('long', input, defaultDcaConfig)).not.toThrow();
  });
});
