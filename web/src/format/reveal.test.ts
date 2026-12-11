// Prueba la fecha revelada de una sesión terminada en America/Asuncion: UTC-3 en verano, UTC-4 en invierno hasta 2024 y UTC-3 todo el año desde octubre de 2024.
import { describe, expect, it } from 'vitest';
import { formatRevealDate } from './reveal';

describe('formatRevealDate', () => {
  it('usa UTC-3 en el verano de 2023 (enero)', () => {
    expect(formatRevealDate('2023-01-14T06:15:00.000Z')).toBe('14 ene 2023, 03:15');
  });
  it('usa UTC-3 en marzo de 2023, antes del cambio al invierno', () => {
    expect(formatRevealDate('2023-03-14T06:15:00.000Z')).toBe('14 mar 2023, 03:15');
  });
  it('usa UTC-4 en el invierno de 2023 (julio)', () => {
    expect(formatRevealDate('2023-07-14T07:15:00.000Z')).toBe('14 jul 2023, 03:15');
  });
  it('usa UTC-3 en julio de 2025 (sin cambio de horario desde octubre de 2024)', () => {
    expect(formatRevealDate('2025-07-14T06:15:00.000Z')).toBe('14 jul 2025, 03:15');
  });
  it('cambia de día según la hora de Asunción', () => {
    expect(formatRevealDate('2023-01-01T02:30:00.000Z')).toBe('31 dic 2022, 23:30');
  });
  it('muestra la medianoche como 00:00 y no como 24:00', () => {
    expect(formatRevealDate('2023-01-14T03:00:00.000Z')).toBe('14 ene 2023, 00:00');
  });
  it('no deja punto después del mes abreviado', () => {
    expect(formatRevealDate('2023-09-05T12:00:00.000Z')).not.toMatch(/\./);
  });
});
