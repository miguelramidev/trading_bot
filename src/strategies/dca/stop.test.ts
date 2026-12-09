// Prueba computeStop (stop del Futures DCA): el más lejos entre la EMA50 de 4h y el mínimo/máximo de las últimas 10
// velas de 4h, redondeado hacia afuera al tickSize, con su origen (stopSource) y null cuando faltan datos.
import { describe, expect, it } from 'vitest';
import { defaultDcaConfig } from '../../config/dca.js';
import type { SymbolFilters } from '../../exchange/types.js';
import { flatFourHourSeries, fourHourSeries, solFilters } from '../../../tests/fixtures/dca/candles.js';
import { computeStop } from './stop.js';

/** Par con tick de 0,5 para ver el redondeo hacia afuera sin ambigüedad. */
const coarseTick: SymbolFilters = { ...solFilters, tickSize: 0.5, tickDecimals: 1 };

describe('computeStop: long', () => {
  it('toma la EMA50 de 4h cuando el mínimo reciente queda más cerca de la entrada', () => {
    const stop = computeStop('long', fourHourSeries(), defaultDcaConfig, solFilters);
    expect(stop).not.toBeNull();
    expect(stop?.source).toBe('ema4h');
    expect(stop?.stopPrice).toBe(144.7);
    expect(stop?.swingLevel).toBeGreaterThan(stop?.ema4h ?? Infinity);
  });

  it('toma el mínimo de las últimas 10 velas cuando queda por debajo de la EMA50', () => {
    const stop = computeStop('long', fourHourSeries({ swingDepth: 30 }), defaultDcaConfig, solFilters);
    expect(stop?.source).toBe('swing');
    expect(stop?.stopPrice).toBe(125.7);
    expect(stop?.swingLevel).toBeCloseTo(125.7, 8);
    expect(stop?.ema4h).toBeCloseTo(144.7, 6);
  });

  it('redondea hacia abajo (más lejos de la entrada): mínimo 149,7 con tick 0,5 da 149,5', () => {
    const stop = computeStop('long', flatFourHourSeries(150, 0.3), defaultDcaConfig, coarseTick);
    expect(stop?.stopPrice).toBe(149.5);
  });

  it('un valor que ya es múltiplo del tick no se mueve', () => {
    const stop = computeStop('long', flatFourHourSeries(150, 0.5), defaultDcaConfig, coarseTick);
    expect(stop?.stopPrice).toBe(149.5);
  });

  it('con la EMA exactamente igual al mínimo, el origen es swing', () => {
    const stop = computeStop('long', flatFourHourSeries(150, 0), defaultDcaConfig, solFilters);
    expect(stop?.stopPrice).toBe(150);
    expect(stop?.source).toBe('swing');
  });

  it('el mínimo mira solo las últimas 10 velas: uno de hace 11 velas se ignora, uno de hace 10 cuenta', () => {
    const ignored = computeStop('long', flatFourHourSeries(150, 0.5, { spike: 20, spikeFromEnd: 11 }), defaultDcaConfig, solFilters);
    expect(ignored?.swingLevel).toBeCloseTo(149.5, 8);
    const counted = computeStop('long', flatFourHourSeries(150, 0.5, { spike: 20, spikeFromEnd: 10 }), defaultDcaConfig, solFilters);
    expect(counted?.swingLevel).toBeCloseTo(129.5, 8);
    expect(counted?.stopPrice).toBe(129.5);
  });
});

describe('computeStop: short', () => {
  it('toma el máximo de las últimas 10 velas cuando queda por encima de la EMA50', () => {
    const stop = computeStop('short', flatFourHourSeries(150, 0.5, { spike: 20 }), defaultDcaConfig, solFilters);
    expect(stop?.source).toBe('swing');
    expect(stop?.stopPrice).toBe(170.5);
  });

  it('toma la EMA50 de 4h cuando el máximo reciente queda más cerca', () => {
    const stop = computeStop('short', fourHourSeries({ direction: -1 }), defaultDcaConfig, solFilters);
    expect(stop?.source).toBe('ema4h');
    expect(stop?.stopPrice).toBe(55.3);
    expect(stop?.swingLevel).toBeLessThan(stop?.ema4h ?? -Infinity);
  });

  it('redondea hacia arriba (más lejos de la entrada): máximo 150,3 con tick 0,5 da 150,5', () => {
    const stop = computeStop('short', flatFourHourSeries(150, 0.3), defaultDcaConfig, coarseTick);
    expect(stop?.stopPrice).toBe(150.5);
  });
});

describe('computeStop: datos insuficientes', () => {
  it('con menos velas que el período de la EMA devuelve null', () => {
    expect(computeStop('long', flatFourHourSeries(150, 0.5, { count: 49 }), defaultDcaConfig, solFilters)).toBeNull();
  });

  it('sin velas devuelve null para long y short, sin lanzar', () => {
    expect(computeStop('long', [], defaultDcaConfig, solFilters)).toBeNull();
    expect(computeStop('short', [], defaultDcaConfig, solFilters)).toBeNull();
  });

  it('con justo el período de la EMA ya devuelve un stop', () => {
    expect(computeStop('long', flatFourHourSeries(150, 0.5, { count: 50 }), defaultDcaConfig, solFilters)).not.toBeNull();
  });

  it('un NaN en el último cierre devuelve null en vez de un stop NaN', () => {
    const bars = flatFourHourSeries(150).map((bar, i, all) => (i === all.length - 1 ? { ...bar, close: Number.NaN } : bar));
    expect(computeStop('long', bars, defaultDcaConfig, solFilters)).toBeNull();
  });

  it('un NaN en el mínimo reciente no produce un stop NaN', () => {
    const bars = flatFourHourSeries(150).map((bar, i, all) => (i === all.length - 3 ? { ...bar, low: Number.NaN } : bar));
    const stop = computeStop('long', bars, defaultDcaConfig, solFilters);
    expect(stop === null || Number.isFinite(stop.stopPrice)).toBe(true);
  });
});
