// Prueba la configuración del protocolo de validación (TB-29): valores por defecto, rechazo de valores inválidos y de claves desconocidas.
import { describe, expect, it } from 'vitest';
import { defaultValidationConfig, parseValidationConfig } from './validation.js';

describe('parseValidationConfig', () => {
  it('sin argumentos devuelve t > 3 y potencia del 80%', () => {
    expect(parseValidationConfig()).toEqual({ minTStatistic: 3, powerZ: 0.84, negligibleSpreadFactor: 100 });
    expect(defaultValidationConfig).toEqual({ minTStatistic: 3, powerZ: 0.84, negligibleSpreadFactor: 100 });
  });

  it('acepta valores propios', () => {
    expect(parseValidationConfig({ minTStatistic: 2 }).minTStatistic).toBe(2);
  });

  it('rechaza un umbral no positivo y nombra el parámetro', () => {
    expect(() => parseValidationConfig({ minTStatistic: 0 })).toThrow(/minTStatistic/);
  });

  it('rechaza una potencia negativa y claves desconocidas', () => {
    expect(() => parseValidationConfig({ powerZ: -1 })).toThrow(/powerZ/);
    expect(() => parseValidationConfig({ otro: 1 })).toThrow(/Configuración de validación inválida/);
  });
});
