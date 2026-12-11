// Prueba el tiempo de sesión del panel de práctica: hora del día desde `t` y desde `m`, número de vela y tiempo simulado.
import { describe, expect, it } from 'vitest';
import { barNumber, clock, clockFromMinute, elapsed } from './session-time';

const ANCHOR = 946684800; // 2000-01-01 00:00, el ancla de la sesión

describe('clockFromMinute', () => {
  it('da hh:mm del minuto del día', () => {
    expect(clockFromMinute(1275)).toBe('21:15');
    expect(clockFromMinute(0)).toBe('00:00');
    expect(clockFromMinute(1439)).toBe('23:59');
    expect(clockFromMinute(65)).toBe('01:05');
  });
});

describe('clock', () => {
  it('da la hora desde el tiempo de sesión', () => {
    expect(clock(ANCHOR)).toBe('00:00');
    expect(clock(ANCHOR + 76500)).toBe('21:15');
  });
  it('vuelve a 00:00 cada día', () => {
    expect(clock(ANCHOR + 86400)).toBe('00:00');
    expect(clock(ANCHOR + 86400 * 3 + 900)).toBe('00:15');
  });
  it('funciona con t negativo (historial antes del ancla)', () => {
    expect(clock(-900)).toBe('23:45');
    expect(clock(-86400)).toBe('00:00');
    expect(clock(-3600)).toBe('23:00');
  });
  it('nunca muestra NaN ni undefined con t válidos', () => {
    for (const t of [0, -1, 1, 86399, -86399, 2 ** 31]) expect(clock(t)).toMatch(/^\d\d:\d\d$/);
  });
});

describe('barNumber', () => {
  const start = ANCHOR + 900 * 10;
  it('es positivo con signo más después del inicio', () => {
    expect(barNumber(start + 900 * 37, start)).toBe('+37');
  });
  it('es 0 en la vela de inicio', () => {
    expect(barNumber(start, start)).toBe('0');
  });
  it('es negativo en el historial', () => {
    expect(barNumber(start - 900 * 12, start)).toBe('-12');
  });
});

describe('elapsed', () => {
  it('muestra horas y minutos', () => {
    expect(elapsed(37)).toBe('9 h 15 min');
  });
  it('omite los minutos si son 0', () => {
    expect(elapsed(40)).toBe('10 h');
  });
  it('incluye días', () => {
    expect(elapsed(1426)).toBe('14 d 20 h 30 min');
  });
  it('muestra 0 min sin avance', () => {
    expect(elapsed(0)).toBe('0 min');
  });
  it('muestra solo minutos y solo días cuando corresponde', () => {
    expect(elapsed(1)).toBe('15 min');
    expect(elapsed(96)).toBe('1 d');
    expect(elapsed(4)).toBe('1 h');
  });
});
