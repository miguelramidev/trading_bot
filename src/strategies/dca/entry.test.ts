// Prueba detectPullback (entrada en retroceso del Futures DCA): toque de la zona EMA20-EMA50 en las últimas velas,
// RSI dentro del rango del lado (bordes inclusivos), vela de confirmación a favor, datos insuficientes y lado corto espejo.
import { describe, expect, it } from 'vitest';
import { defaultDcaConfig, type DcaConfig } from '../../config/dca.js';
import { HOUR_MS, T0, hourlySeries, mirror } from '../../../tests/fixtures/dca/candles.js';
import { detectPullback } from './entry.js';
import type { DcaBar } from './types.js';

/** Serie alcista con retroceso: la última vela confirma y el RSI queda en torno a 47 (medido, entre 40 y 50). */
const longSeries = () => hourlySeries({ pullbackBars: 6 });
/** Espejo bajista: rebote en vez de retroceso, RSI en torno a 53. */
const shortSeries = () => mirror(longSeries());

function foundEntry(result: ReturnType<typeof detectPullback>) {
  if (!result.found) throw new Error(`no hubo entrada (missingData=${String(result.missingData)})`);
  return result.entry;
}

describe('detectPullback: caso normal', () => {
  it('long: encuentra el retroceso y devuelve los indicadores de la última vela', () => {
    const entry = foundEntry(detectPullback('long', longSeries(), defaultDcaConfig));
    expect(entry.rsi).toBeGreaterThanOrEqual(40);
    expect(entry.rsi).toBeLessThanOrEqual(50);
    expect(entry.atr).toBeGreaterThan(0);
    expect(entry.emaFast).toBeGreaterThan(entry.emaSlow); // tendencia alcista: la rápida arriba
  });

  it('short espejo: encuentra el rebote con el RSI entre 50 y 60 y la EMA rápida abajo', () => {
    const entry = foundEntry(detectPullback('short', shortSeries(), defaultDcaConfig));
    expect(entry.rsi).toBeGreaterThanOrEqual(50);
    expect(entry.rsi).toBeLessThanOrEqual(60);
    expect(entry.emaFast).toBeLessThan(entry.emaSlow);
  });

  it('el espejo suma 100 con el RSI del lado contrario', () => {
    const long = foundEntry(detectPullback('long', longSeries(), defaultDcaConfig));
    const short = foundEntry(detectPullback('short', shortSeries(), defaultDcaConfig));
    expect(long.rsi + short.rsi).toBeCloseTo(100, 6);
  });

  it('un long no encuentra entrada en una serie bajista, ni un short en una alcista', () => {
    expect(detectPullback('long', shortSeries(), defaultDcaConfig).found).toBe(false);
    expect(detectPullback('short', longSeries(), defaultDcaConfig).found).toBe(false);
  });
});

describe('detectPullback: vela de confirmación', () => {
  it('long: una última vela que cierra a la baja no confirma', () => {
    const result = detectPullback('long', hourlySeries({ pullbackBars: 6, lastMove: -0.3 }), defaultDcaConfig);
    expect(result).toEqual({ found: false, missingData: false });
  });

  it('long: una última vela con cierre igual a la apertura no confirma', () => {
    const bars = longSeries();
    const last = bars[bars.length - 1]!;
    const doji: DcaBar[] = [...bars.slice(0, -1), { ...last, open: last.close }];
    expect(detectPullback('long', doji, defaultDcaConfig)).toEqual({ found: false, missingData: false });
  });

  it('short: una última vela que cierra al alza no confirma', () => {
    const bars = shortSeries();
    const last = bars[bars.length - 1]!;
    const against: DcaBar[] = [...bars.slice(0, -1), { ...last, open: last.close - 0.3, high: last.close + 0.3 }];
    expect(detectPullback('short', against, defaultDcaConfig)).toEqual({ found: false, missingData: false });
  });
});

describe('detectPullback: RSI', () => {
  it('long: sin retroceso el RSI queda por encima de 50 y no hay entrada', () => {
    const result = detectPullback('long', hourlySeries({ pullbackBars: 0, lastMove: 0.3 }), defaultDcaConfig);
    expect(result).toEqual({ found: false, missingData: false });
  });

  it('long: un retroceso muy profundo deja el RSI por debajo de 40 y no hay entrada', () => {
    const result = detectPullback('long', hourlySeries({ pullbackBars: 10, pullbackStep: 1 }), defaultDcaConfig);
    expect(result).toEqual({ found: false, missingData: false });
  });

  it('los bordes del rango son inclusivos: RSI igual al mínimo o al máximo entra, un epsilon afuera no', () => {
    const bars = longSeries();
    const rsiValue = foundEntry(detectPullback('long', bars, defaultDcaConfig)).rsi;
    const exact: DcaConfig = { ...defaultDcaConfig, rsiLongMin: rsiValue, rsiLongMax: rsiValue };
    expect(detectPullback('long', bars, exact).found).toBe(true);

    const justAbove: DcaConfig = { ...defaultDcaConfig, rsiLongMin: rsiValue + 1e-9, rsiLongMax: 100 };
    expect(detectPullback('long', bars, justAbove).found).toBe(false);
    const justBelow: DcaConfig = { ...defaultDcaConfig, rsiLongMin: 0, rsiLongMax: rsiValue - 1e-9 };
    expect(detectPullback('long', bars, justBelow).found).toBe(false);
  });

  it('short: mismos bordes inclusivos con el rango corto', () => {
    const bars = shortSeries();
    const rsiValue = foundEntry(detectPullback('short', bars, defaultDcaConfig)).rsi;
    const exact: DcaConfig = { ...defaultDcaConfig, rsiShortMin: rsiValue, rsiShortMax: rsiValue };
    expect(detectPullback('short', bars, exact).found).toBe(true);
    const justAbove: DcaConfig = { ...defaultDcaConfig, rsiShortMin: rsiValue + 1e-9, rsiShortMax: 100 };
    expect(detectPullback('short', bars, justAbove).found).toBe(false);
    const justBelow: DcaConfig = { ...defaultDcaConfig, rsiShortMin: 0, rsiShortMax: rsiValue - 1e-9 };
    expect(detectPullback('short', bars, justBelow).found).toBe(false);
  });

  it('el rango del long no se usa para el short (rangos distintos)', () => {
    const bars = longSeries();
    const rsiValue = foundEntry(detectPullback('long', bars, defaultDcaConfig)).rsi;
    // Mover solo el rango corto no cambia el resultado del long.
    const shortMoved: DcaConfig = { ...defaultDcaConfig, rsiShortMin: 90, rsiShortMax: 91 };
    expect(foundEntry(detectPullback('long', bars, shortMoved)).rsi).toBe(rsiValue);
  });
});

describe('detectPullback: toque de la zona EMA20-EMA50', () => {
  /** Tendencia, una vela que se hunde hasta la zona y dos velas fuertes al alza que la dejan lejos. */
  function touchTwoCandlesAgo(): DcaBar[] {
    const bars: DcaBar[] = [];
    let close = 0;
    for (let i = 0; i < 297; i++) {
      const open = i === 0 ? 100 : close;
      close = 100 + i * 0.2 + (i % 2 === 0 ? 0.15 : -0.15);
      bars.push({ openTime: T0 + i * HOUR_MS, open, high: Math.max(open, close) + 0.3, low: Math.min(open, close) - 0.3, close });
    }
    const trendEnd = close;
    const dip = trendEnd - 6;
    bars.push({ openTime: T0 + 297 * HOUR_MS, open: trendEnd, high: trendEnd + 0.1, low: dip - 0.1, close: dip });
    bars.push({ openTime: T0 + 298 * HOUR_MS, open: trendEnd + 4, high: trendEnd + 5.1, low: trendEnd + 3.9, close: trendEnd + 5 });
    bars.push({ openTime: T0 + 299 * HOUR_MS, open: trendEnd + 9, high: trendEnd + 10.1, low: trendEnd + 8.9, close: trendEnd + 10 });
    return bars;
  }
  const anyRsi: DcaConfig = { ...defaultDcaConfig, rsiLongMin: 0, rsiLongMax: 100 };

  it('un toque en la antepenúltima vela de la ventana de 3 alcanza', () => {
    expect(detectPullback('long', touchTwoCandlesAgo(), anyRsi).found).toBe(true);
  });

  it('el mismo toque fuera de la ventana (ventana de 2 o de 1) no alcanza', () => {
    const bars = touchTwoCandlesAgo();
    expect(detectPullback('long', bars, { ...anyRsi, touchLookbackCandles: 2 })).toEqual({ found: false, missingData: false });
    expect(detectPullback('long', bars, { ...anyRsi, touchLookbackCandles: 1 })).toEqual({ found: false, missingData: false });
  });

  it('sin ningún toque en la ventana no hay entrada, aunque el RSI y la vela estén bien', () => {
    // Todas las velas de la ventana quedan por encima de la zona: se sube la serie entera de las últimas 3.
    const bars = touchTwoCandlesAgo().map((bar, i) =>
      i >= 297 ? { ...bar, open: bar.open + 20, high: bar.high + 20, low: bar.low + 20, close: bar.close + 20 } : bar,
    );
    expect(detectPullback('long', bars, anyRsi)).toEqual({ found: false, missingData: false });
  });

  it('short: toque por debajo de la zona dos velas atrás, con el espejo', () => {
    const bars = mirror(touchTwoCandlesAgo());
    const anyShortRsi: DcaConfig = { ...defaultDcaConfig, rsiShortMin: 0, rsiShortMax: 100 };
    expect(detectPullback('short', bars, anyShortRsi).found).toBe(true);
    expect(detectPullback('short', bars, { ...anyShortRsi, touchLookbackCandles: 1 }).found).toBe(false);
  });
});

describe('detectPullback: datos insuficientes y basura', () => {
  it('con pocas velas avisa missingData en vez de decidir', () => {
    expect(detectPullback('long', longSeries().slice(-30), defaultDcaConfig)).toEqual({ found: false, missingData: true });
  });

  it('sin velas no lanza y avisa missingData', () => {
    expect(detectPullback('long', [], defaultDcaConfig)).toEqual({ found: false, missingData: true });
  });

  it('un NaN en el cierre de la última vela avisa missingData', () => {
    const bars = longSeries();
    const last = bars[bars.length - 1]!;
    expect(detectPullback('long', [...bars.slice(0, -1), { ...last, close: Number.NaN }], defaultDcaConfig)).toEqual({
      found: false,
      missingData: true,
    });
  });

  it('un NaN en una vela del medio no produce una entrada falsa', () => {
    const bars = longSeries();
    const poisoned = bars.map((bar, i) => (i === 150 ? { ...bar, close: Number.NaN } : bar));
    expect(detectPullback('long', poisoned, defaultDcaConfig).found).toBe(false);
  });

  it('no modifica las velas que recibe', () => {
    const bars = Object.freeze(longSeries().map((bar) => Object.freeze({ ...bar })));
    expect(() => detectPullback('long', bars, defaultDcaConfig)).not.toThrow();
  });
});
