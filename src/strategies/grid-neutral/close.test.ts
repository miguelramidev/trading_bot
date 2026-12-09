// Prueba shouldCloseGrid (TB-8): cierre por salir del rango (límites exactos) o por ADX alto (límite exacto),
// prioridad del rango sobre el ADX, y entradas vacías o cortas.
import { describe, expect, it } from 'vitest';
import { parseGridConfig } from '../../config/grid.js';
import { adx, type HlcBar } from '../../indicators/index.js';
import { shouldCloseGrid } from './close.js';

const plan = { lowerPrice: 148, upperPrice: 152 };

/** Velas planas: ADX 0 (sin movimiento direccional). */
function flat(count: number, close = 150): HlcBar[] {
  return Array.from({ length: count }, () => ({ high: 152, low: 148, close }));
}

/** Velas en tendencia alcista fuerte: ADX muy alto. */
function trending(count: number): HlcBar[] {
  return Array.from({ length: count }, (_, i) => ({ high: 102 + 2 * i, low: 98 + 2 * i, close: 100 + 2 * i }));
}

const wide = { lowerPrice: 0, upperPrice: 1_000_000 };

describe('shouldCloseGrid: rango', () => {
  it('cierra con out_of_range si la última vela cierra bajo el piso', () => {
    const decision = shouldCloseGrid(plan, [...flat(40), { high: 150, low: 146, close: 147.99 }]);
    expect(decision).toMatchObject({ close: true, code: 'out_of_range' });
  });

  it('cierra con out_of_range si la última vela cierra sobre el techo', () => {
    const decision = shouldCloseGrid(plan, [...flat(40), { high: 154, low: 150, close: 152.01 }]);
    expect(decision).toMatchObject({ close: true, code: 'out_of_range' });
  });

  it('cerrar justo en el piso o en el techo no cierra el grid', () => {
    expect(shouldCloseGrid(plan, [...flat(40), { high: 150, low: 146, close: 148 }])).toEqual({ close: false });
    expect(shouldCloseGrid(plan, [...flat(40), { high: 154, low: 150, close: 152 }])).toEqual({ close: false });
  });

  it('una mecha fuera del rango con cierre adentro no cierra', () => {
    expect(shouldCloseGrid(plan, [...flat(40), { high: 160, low: 140, close: 150 }])).toEqual({ close: false });
  });

  it('solo mira la última vela: un cierre fuera en una vela anterior no cierra', () => {
    const candles = [...flat(38), { high: 152, low: 148, close: 200 }, ...flat(1)];
    expect(shouldCloseGrid(plan, candles)).toEqual({ close: false });
  });

  it('lista vacía no cierra', () => {
    expect(shouldCloseGrid(plan, [])).toEqual({ close: false });
  });

  it('con pocas velas para el ADX solo evalúa el rango', () => {
    expect(shouldCloseGrid(wide, trending(5))).toEqual({ close: false });
    expect(shouldCloseGrid(plan, [{ high: 150, low: 146, close: 140 }])).toMatchObject({ close: true, code: 'out_of_range' });
  });

  it('el motivo menciona el precio de cierre y el rango', () => {
    const decision = shouldCloseGrid(plan, [...flat(40), { high: 154, low: 150, close: 153.5 }]);
    expect(decision.close && decision.reason).toContain('153.5');
  });
});

describe('shouldCloseGrid: ADX', () => {
  it('cierra con adx_trend si el ADX supera el umbral', () => {
    expect(shouldCloseGrid(wide, trending(60))).toMatchObject({ close: true, code: 'adx_trend' });
  });

  it('velas planas (ADX bajo) no cierran', () => {
    expect(shouldCloseGrid(plan, flat(60))).toEqual({ close: false });
  });

  it('el ADX igual al umbral no cierra y apenas arriba sí', () => {
    const candles = trending(60);
    const value = adx(candles, 14).at(-1);
    expect(value).toBeGreaterThan(0);
    expect(shouldCloseGrid(wide, candles, parseGridConfig({ closeAdxMin: value }))).toEqual({ close: false });
    expect(shouldCloseGrid(wide, candles, parseGridConfig({ closeAdxMin: (value ?? 0) - 1e-6 }))).toMatchObject({
      close: true,
      code: 'adx_trend',
    });
  });

  it('con velas de ADX alto y cierre fuera del rango, gana out_of_range', () => {
    const decision = shouldCloseGrid({ lowerPrice: 0, upperPrice: 100 }, trending(60));
    expect(decision).toMatchObject({ close: true, code: 'out_of_range' });
  });

  it('exactamente las velas mínimas para el ADX (28) ya lo evalúan; con 27 no', () => {
    expect(shouldCloseGrid(wide, trending(28))).toMatchObject({ close: true, code: 'adx_trend' });
    expect(shouldCloseGrid(wide, trending(27))).toEqual({ close: false });
  });
});
