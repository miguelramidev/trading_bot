// Prueba lastConfirmedPivot (variante B de la tendencia de 1h, TB-43) por su interfaz pública: un pivote solo vale cuando las
// k velas de la derecha ya cerraron, los empates no son pivote, el corto usa máximos, indexAgo cuenta desde la última vela,
// gana el pivote más reciente y no hay pivote en series monótonas o demasiado cortas.
import { describe, expect, it } from 'vitest';
import { lastConfirmedPivot } from './swing.js';
import type { TrendBar } from './types.js';

const BAR_MS = 15 * 60_000;

/** Velas con los low y high dados (open y close dentro del rango); solo importan low y high. */
function bars(lows: readonly number[], highs: readonly number[]): TrendBar[] {
  return lows.map((low, i) => {
    const high = highs[i] ?? low + 1;
    return { openTime: i * BAR_MS, open: low, high, low, close: high };
  });
}

/** Velas donde solo importan los low (high siempre 1000, nunca pivote de máximo). */
const fromLows = (lows: readonly number[]): TrendBar[] => bars(lows, lows.map(() => 1000));
/** Velas donde solo importan los high (low siempre 1, nunca pivote de mínimo). */
const fromHighs = (highs: readonly number[]): TrendBar[] => bars(highs.map(() => 1), highs);

describe('lastConfirmedPivot', () => {
  it('no confirma el pivote en la vela siguiente pero sí dos velas después (k = 2)', () => {
    const lows = [10, 9, 5, 9, 10];
    expect(lastConfirmedPivot(fromLows(lows.slice(0, 4)), 'long', 2)).toBeNull();
    expect(lastConfirmedPivot(fromLows(lows), 'long', 2)).toEqual({ price: 5, indexAgo: 2 });
  });

  it('con k = 1 el pivote vale una vela después', () => {
    expect(lastConfirmedPivot(fromLows([10, 5, 9]), 'long', 1)).toEqual({ price: 5, indexAgo: 1 });
    expect(lastConfirmedPivot(fromLows([10, 5]), 'long', 1)).toBeNull();
  });

  it('un empate con una vela vecina de la izquierda no es pivote', () => {
    expect(lastConfirmedPivot(fromLows([5, 9, 5, 9, 10]), 'long', 2)).toBeNull();
  });

  it('un empate con una vela vecina de la derecha no es pivote', () => {
    expect(lastConfirmedPivot(fromLows([10, 9, 5, 9, 5]), 'long', 2)).toBeNull();
    expect(lastConfirmedPivot(fromLows([10, 9, 5, 5, 10]), 'long', 2)).toBeNull();
  });

  it('un mínimo que no es el menor de las dos velas de cada lado no es pivote', () => {
    // La vela 2 (low 5) tiene a la izquierda un 4 a dos velas: no es pivote con k = 2.
    expect(lastConfirmedPivot(fromLows([4, 9, 5, 9, 10]), 'long', 2)).toBeNull();
  });

  it('el corto usa máximos', () => {
    expect(lastConfirmedPivot(fromHighs([1, 2, 9, 2, 1]), 'short', 2)).toEqual({ price: 9, indexAgo: 2 });
  });

  it('el largo ignora los máximos y el corto ignora los mínimos', () => {
    expect(lastConfirmedPivot(fromHighs([1, 2, 9, 2, 1]), 'long', 2)).toBeNull();
    expect(lastConfirmedPivot(fromLows([10, 9, 5, 9, 10]), 'short', 2)).toBeNull();
  });

  it('el corto no confirma un máximo con empate', () => {
    expect(lastConfirmedPivot(fromHighs([1, 2, 9, 9, 1]), 'short', 2)).toBeNull();
  });

  it('devuelve el pivote más reciente cuando hay varios', () => {
    // Índices 0..8; pivotes en 2 (low 3) y en 6 (low 5). Gana el de 6: indexAgo = 8 - 6 = 2.
    expect(lastConfirmedPivot(fromLows([10, 9, 3, 9, 10, 9, 5, 9, 10]), 'long', 2)).toEqual({ price: 5, indexAgo: 2 });
  });

  it('busca hacia atrás hasta el primer pivote válido de la ventana', () => {
    // Pivote en 2 (low 3); lo que viene después sube sin formar otro. Última vela = 8, así que indexAgo = 6.
    expect(lastConfirmedPivot(fromLows([10, 9, 3, 9, 10, 11, 12, 13, 14]), 'long', 2)).toEqual({ price: 3, indexAgo: 6 });
  });

  it('devuelve el precio del low (no del cierre) de la vela pivote', () => {
    const series: TrendBar[] = [
      { openTime: 0, open: 20, high: 21, low: 19, close: 20 },
      { openTime: BAR_MS, open: 20, high: 20, low: 18, close: 19 },
      { openTime: 2 * BAR_MS, open: 19, high: 19, low: 12.5, close: 18 },
      { openTime: 3 * BAR_MS, open: 18, high: 20, low: 17, close: 19 },
      { openTime: 4 * BAR_MS, open: 19, high: 22, low: 18, close: 21 },
    ];
    expect(lastConfirmedPivot(series, 'long', 2)).toEqual({ price: 12.5, indexAgo: 2 });
  });

  it('no hay pivote en una serie que solo baja o solo sube', () => {
    expect(lastConfirmedPivot(fromLows([10, 9, 8, 7, 6, 5]), 'long', 2)).toBeNull();
    expect(lastConfirmedPivot(fromHighs([1, 2, 3, 4, 5, 6]), 'short', 2)).toBeNull();
  });

  it('no hay pivote en una serie plana', () => {
    expect(lastConfirmedPivot(fromLows([5, 5, 5, 5, 5, 5, 5]), 'long', 2)).toBeNull();
  });

  it('devuelve null con una serie vacía o más corta que 2k + 1', () => {
    expect(lastConfirmedPivot([], 'long', 2)).toBeNull();
    expect(lastConfirmedPivot(fromLows([10, 5, 10, 11]), 'long', 2)).toBeNull();
  });

  it('con k = 3 pide tres velas cerradas a cada lado', () => {
    const lows = [10, 9, 8, 5, 8, 9, 10];
    expect(lastConfirmedPivot(fromLows(lows), 'long', 3)).toEqual({ price: 5, indexAgo: 3 });
    expect(lastConfirmedPivot(fromLows(lows.slice(0, 6)), 'long', 3)).toBeNull();
  });
});
