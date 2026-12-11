// Prueba las velocidades de reproducción del panel de práctica: las cinco, el paso del temporizador de cada una (intervalo y velas por pedido) y los extremos.
import { describe, expect, it } from 'vitest';
import { SPEEDS, playbackStep, stepSpeed } from './speed';

describe('SPEEDS', () => {
  it('son 1, 2, 5, 10 y 20 velas por segundo', () => {
    expect([...SPEEDS]).toEqual([1, 2, 5, 10, 20]);
  });
});

describe('playbackStep', () => {
  it.each([
    [1, 1000, 1],
    [2, 500, 1],
    [5, 200, 1],
    [10, 100, 1],
    [20, 100, 2],
  ] as const)('a %i velas/s pide cada %i ms con count %i', (speed, intervalMs, count) => {
    expect(playbackStep(speed)).toEqual({ intervalMs, count });
  });
});

describe('stepSpeed', () => {
  it('sube y baja a la velocidad vecina', () => {
    expect(stepSpeed(1, 1)).toBe(2);
    expect(stepSpeed(2, 1)).toBe(5);
    expect(stepSpeed(5, 1)).toBe(10);
    expect(stepSpeed(10, 1)).toBe(20);
    expect(stepSpeed(20, -1)).toBe(10);
    expect(stepSpeed(2, -1)).toBe(1);
  });

  it('en los extremos no cambia', () => {
    expect(stepSpeed(20, 1)).toBe(20);
    expect(stepSpeed(1, -1)).toBe(1);
  });
});
