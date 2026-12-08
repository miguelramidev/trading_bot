// Prueba el detector de régimen: classify (límites exactos), la confirmación, detectRegime con series
// de lateral / alcista / bajista / dudoso, y que no mira el futuro.
import { describe, expect, it } from 'vitest';
import { defaultRegimeConfig, parseRegimeConfig } from '../config/regime.js';
import {
  barAround,
  downtrendBars,
  FOUR_HOURS_MS,
  longMixedBars,
  mixedBars,
  rangingBars,
  reversalBars,
  T0,
  timed,
  uptrendBars,
} from '../../tests/fixtures/regime/series.js';
import { classify, detectRegime, type Regime, type RegimeBar, type RegimeValues } from './detector.js';

const cfg = defaultRegimeConfig;
/** Config con arranque corto, para probar el comportamiento con series de 250 a 400 velas. */
const short = parseRegimeConfig({ warmupCandles: 200 });

/** Valores de una tendencia alcista clara; cada test cambia solo lo que prueba. */
function values(overrides: Partial<RegimeValues> = {}): RegimeValues {
  return { close: 110, emaFast: 105, emaSlow: 100, adx: 30, bbWidth: 0.05, bbWidthMedian: 0.04, ...overrides };
}

describe('classify', () => {
  it('ADX 25 exacto no es tendencia; 25,01 sí', () => {
    expect(classify(values({ adx: 25 }), cfg)).toBe('dudoso');
    expect(classify(values({ adx: 25.01 }), cfg)).toBe('tendencia_alcista');
  });

  it('ADX 20 exacto no es lateral; 19,99 sí', () => {
    const calm = { bbWidth: 0.03, bbWidthMedian: 0.04 };
    expect(classify(values({ adx: 20, ...calm }), cfg)).toBe('dudoso');
    expect(classify(values({ adx: 19.99, ...calm }), cfg)).toBe('lateral');
  });

  it('un ancho igual a la mediana no es lateral', () => {
    expect(classify(values({ adx: 10, bbWidth: 0.04, bbWidthMedian: 0.04 }), cfg)).toBe('dudoso');
    expect(classify(values({ adx: 10, bbWidth: 0.0399, bbWidthMedian: 0.04 }), cfg)).toBe('lateral');
  });

  it('con ADX bajo pero ancho alto no es lateral', () => {
    expect(classify(values({ adx: 10, bbWidth: 0.08 }), cfg)).toBe('dudoso');
  });

  it('tendencia bajista: cierre y EMA rápida debajo de la lenta', () => {
    expect(classify(values({ close: 90, emaFast: 95, emaSlow: 100 }), cfg)).toBe('tendencia_bajista');
  });

  it('precio y EMA rápida de lados distintos de la lenta es dudoso', () => {
    expect(classify(values({ close: 90, emaFast: 105, emaSlow: 100 }), cfg)).toBe('dudoso');
    expect(classify(values({ close: 110, emaFast: 95, emaSlow: 100 }), cfg)).toBe('dudoso');
  });

  it('el cierre justo sobre la EMA lenta no define tendencia', () => {
    expect(classify(values({ close: 100 }), cfg)).toBe('dudoso');
  });

  it('con cualquier valor NaN es dudoso', () => {
    for (const key of ['close', 'emaFast', 'emaSlow', 'adx', 'bbWidth', 'bbWidthMedian'] as const) {
      expect(classify(values({ [key]: Number.NaN }), cfg), key).toBe('dudoso');
    }
  });

  it('usa los umbrales de la configuración recibida', () => {
    const strict = parseRegimeConfig({ adxTrendMin: 40, adxRangeMax: 30 });
    expect(classify(values({ adx: 35 }), strict)).toBe('dudoso');
    expect(classify(values({ adx: 41 }), strict)).toBe('tendencia_alcista');
    expect(classify(values({ adx: 25, bbWidth: 0.03 }), strict)).toBe('lateral');
  });
});

describe('detectRegime: datos insuficientes y forma de la salida', () => {
  it('con 499 velas todo es dudoso (crudo y confirmado) aunque los valores se informen', () => {
    const readings = detectRegime(uptrendBars(499));
    expect(readings).toHaveLength(499);
    expect(readings.every((r) => r.raw === 'dudoso' && r.confirmed === 'dudoso')).toBe(true);
    expect(readings.at(-1)!.values.adx).toBeGreaterThan(25); // los values salen igual
  });

  it('desde la vela 500 (índice 499) puede haber régimen; el confirmado llega con la siguiente', () => {
    const readings = detectRegime(uptrendBars(501));
    expect(readings[498]!.raw).toBe('dudoso');
    expect(readings[499]!.raw).toBe('tendencia_alcista');
    expect(readings[499]!.confirmed).toBe('dudoso'); // confirmCandles=2
    expect(readings[500]!.confirmed).toBe('tendencia_alcista');
  });

  it('el arranque se toma de la configuración: warmupCandles 200 da régimen desde la vela 200', () => {
    const readings = detectRegime(uptrendBars(300), short);
    expect(readings[198]!.raw).toBe('dudoso');
    expect(readings[199]!.raw).toBe('tendencia_alcista');
  });

  it('con lista vacía devuelve lista vacía', () => {
    expect(detectRegime([])).toEqual([]);
  });

  it('una lectura por vela y los valores de la última vela salen de los indicadores', () => {
    const bars = uptrendBars(300);
    const last = detectRegime(bars, short).at(-1)!;
    expect(last.values.close).toBe(bars.at(-1)!.close);
    expect(last.values.adx).toBeGreaterThan(99);
    expect(last.values.emaFast).toBeGreaterThan(last.values.emaSlow);
  });

  it('en las primeras velas los valores son NaN, no 0', () => {
    const first = detectRegime(uptrendBars(250))[0]!;
    expect(first.values.emaSlow).toBeNaN();
    expect(first.values.adx).toBeNaN();
  });

  it('un precio plano no rompe nada: ADX 0, ancho 0 y nunca lateral', () => {
    const flat = timed(Array.from({ length: 300 }, () => barAround(100, 0)));
    const last = detectRegime(flat, short).at(-1)!;
    expect(last.values.adx).toBe(0);
    expect(last.values.bbWidth).toBe(0);
    expect(last.raw).toBe('dudoso'); // ancho 0 no es menor que la mediana 0
  });
});

describe('detectRegime: series', () => {
  it('lateral: onda que se achica', () => {
    const last = detectRegime(rangingBars(), short).at(-1)!;
    expect(last.raw).toBe('lateral');
    expect(last.confirmed).toBe('lateral');
    expect(last.values.adx).toBeLessThan(20);
    expect(last.values.bbWidth).toBeLessThan(last.values.bbWidthMedian);
  });

  it('tendencia alcista sostenida', () => {
    const last = detectRegime(uptrendBars(), short).at(-1)!;
    expect(last.confirmed).toBe('tendencia_alcista');
  });

  it('tendencia bajista sostenida', () => {
    const last = detectRegime(downtrendBars(), short).at(-1)!;
    expect(last.confirmed).toBe('tendencia_bajista');
  });

  it('con la configuración por defecto (500 velas de arranque) la tendencia se confirma en una serie larga', () => {
    expect(detectRegime(uptrendBars(600)).at(-1)!.confirmed).toBe('tendencia_alcista');
    expect(detectRegime(downtrendBars(600)).at(-1)!.confirmed).toBe('tendencia_bajista');
  });

  it('dudoso: ADX alto pero el cierre cayó bajo la EMA lenta con la rápida todavía arriba', () => {
    const last = detectRegime(reversalBars(), short).at(-1)!;
    expect(last.values.adx).toBeGreaterThan(25);
    expect(last.values.close).toBeLessThan(last.values.emaSlow);
    expect(last.values.emaFast).toBeGreaterThan(last.values.emaSlow);
    expect(last.raw).toBe('dudoso');
    expect(last.confirmed).toBe('dudoso');
  });
});

describe('detectRegime: confirmación', () => {
  /**
   * Modelo de referencia escrito distinto del código (ventana de crudos en vez de racha): el régimen
   * confirmado cambia a `r` cuando los últimos `n` crudos son todos `r` y `r` no es el confirmado.
   */
  function expectedConfirmed(raws: Regime[], n: number): Regime[] {
    let current: Regime = 'dudoso';
    return raws.map((_, i) => {
      const window = raws.slice(Math.max(0, i - n + 1), i + 1);
      const candidate = raws[i] as Regime;
      if (window.length === n && window.every((r) => r === candidate)) current = candidate;
      return current;
    });
  }

  const bars = mixedBars();

  it('la serie de prueba tiene cambios de régimen reales', () => {
    const readings = detectRegime(bars, short);
    const confirmedSet = new Set(readings.map((r) => r.confirmed));
    expect(confirmedSet.has('lateral')).toBe(true);
    expect(confirmedSet.has('tendencia_alcista')).toBe(true);
    expect(confirmedSet.has('tendencia_bajista')).toBe(true);
  });

  it('arranca en dudoso', () => {
    expect(detectRegime(bars, short)[0]!.confirmed).toBe('dudoso');
  });

  it.each([1, 2, 3, 5])('con confirmCandles=%i el confirmado sigue el modelo de referencia', (n) => {
    const readings = detectRegime(bars, parseRegimeConfig({ confirmCandles: n, warmupCandles: 200 }));
    const raws = readings.map((r) => r.raw);
    expect(readings.map((r) => r.confirmed)).toEqual(expectedConfirmed(raws, n));
  });

  it('confirmCandles=1 es inmediato: confirmado igual al crudo en todas las velas', () => {
    const readings = detectRegime(bars, parseRegimeConfig({ confirmCandles: 1, warmupCandles: 200 }));
    expect(readings.every((r) => r.confirmed === r.raw)).toBe(true);
  });

  it('con confirmCandles=2 el primer cambio llega en la 2ª vela seguida, no en la 1ª', () => {
    const readings = detectRegime(bars, short);
    const first =readings.findIndex((r) => r.raw !== 'dudoso');
    expect(first).toBeGreaterThan(-1);
    expect(readings[first]!.confirmed).toBe('dudoso');
    expect(readings[first + 1]!.raw).toBe(readings[first]!.raw);
    expect(readings[first + 1]!.confirmed).toBe(readings[first]!.raw);
  });

  it('una vela distinta corta la racha: cualquier confirmado nuevo viene tras N crudos iguales', () => {
    const readings = detectRegime(bars, short);
    for (let i = 1; i < readings.length; i++) {
      if (readings[i]!.confirmed !== readings[i - 1]!.confirmed) {
        expect(readings[i]!.raw).toBe(readings[i]!.confirmed);
        expect(readings[i - 1]!.raw).toBe(readings[i]!.confirmed);
      }
    }
  });

  it('una vela suelta de otro régimen no cambia el confirmado (A-B-A)', () => {
    const readings = detectRegime(bars, short);
    const blips = readings.flatMap((r, i) =>
      i > 0 && i < readings.length - 1 && readings[i - 1]!.raw === readings[i + 1]!.raw && r.raw !== readings[i - 1]!.raw && readings[i - 1]!.confirmed === readings[i - 1]!.raw
        ? [i]
        : [],
    );
    for (const i of blips) expect(readings[i]!.confirmed).toBe(readings[i - 1]!.confirmed);
  });
});

describe('detectRegime: sin mirar el futuro', () => {
  const longSeries: [string, RegimeBar[]][] = [
    ['mixta', longMixedBars()],
    ['reversión', reversalBars(520)],
    ['lateral', rangingBars(600)],
  ];

  it.each(longSeries)('serie %s (>= 500 velas, config por defecto): la lectura de t no cambia al agregar velas posteriores', (_name, bars) => {
    expect(bars.length).toBeGreaterThanOrEqual(500);
    const full = detectRegime(bars);
    for (const t of [0, 250, 498, 499, 500, 501, 520, bars.length - 1]) {
      expect(detectRegime(bars.slice(0, t + 1))[t], `t=${t}`).toEqual(full[t]);
    }
    expect(full.some((r) => r.raw !== 'dudoso')).toBe(true); // la serie sí produce régimen
  });

  it('con arranque corto, la serie mixta tampoco mira el futuro', () => {
    const bars = mixedBars();
    const full = detectRegime(bars, short);
    for (const t of [0, 199, 200, 250, 300, bars.length - 1]) {
      expect(detectRegime(bars.slice(0, t + 1), short)[t], `t=${t}`).toEqual(full[t]);
    }
  });
});

describe('detectRegime: entrada inválida', () => {
  /** 5 velas válidas; cada test rompe una. */
  const good = (): RegimeBar[] => uptrendBars(5);
  const withBar = (i: number, patch: Partial<RegimeBar>): RegimeBar[] =>
    good().map((b, k) => (k === i ? { ...b, ...patch } : b));

  it('una serie válida corta no lanza', () => {
    expect(() => detectRegime(good())).not.toThrow();
  });

  it.each(['openTime', 'high', 'low', 'close'] as const)('lanza con NaN en %s e indica la vela', (field) => {
    expect(() => detectRegime(withBar(3, { [field]: Number.NaN }))).toThrow(RangeError);
    expect(() => detectRegime(withBar(3, { [field]: Number.NaN }))).toThrow(/vela 3/);
  });

  it.each(['openTime', 'high', 'low', 'close'] as const)('lanza con Infinity en %s e indica la vela', (field) => {
    expect(() => detectRegime(withBar(2, { [field]: Number.POSITIVE_INFINITY }))).toThrow(/vela 2/);
    expect(() => detectRegime(withBar(2, { [field]: Number.NEGATIVE_INFINITY }))).toThrow(/vela 2/);
  });

  it('lanza si high < low', () => {
    expect(() => detectRegime(withBar(1, { high: 10, low: 20, close: 15 }))).toThrow(/vela 1/);
  });

  it('lanza si el cierre queda sobre el máximo o bajo el mínimo', () => {
    const b = good()[4]!;
    expect(() => detectRegime(withBar(4, { close: b.high + 0.01 }))).toThrow(/vela 4.*low <= close <= high/);
    expect(() => detectRegime(withBar(4, { close: b.low - 0.01 }))).toThrow(/vela 4.*low <= close <= high/);
  });

  it('acepta cierre igual al máximo o al mínimo (bordes)', () => {
    const b = good()[4]!;
    expect(() => detectRegime(withBar(4, { close: b.high }))).not.toThrow();
    expect(() => detectRegime(withBar(4, { close: b.low }))).not.toThrow();
  });

  it('lanza con una vela duplicada (mismo openTime)', () => {
    const bars = good();
    bars.splice(3, 0, { ...bars[2]! });
    expect(() => detectRegime(bars)).toThrow(/vela 3/);
  });

  it('lanza con velas desordenadas', () => {
    const bars = good();
    [bars[1], bars[2]] = [bars[2]!, bars[1]!];
    expect(() => detectRegime(bars)).toThrow(/vela 1/);
  });

  it('lanza con un hueco de 8 horas (falta una vela)', () => {
    const bars = good();
    bars.splice(2, 1); // la vela que sigue queda 8h después
    expect(() => detectRegime(bars)).toThrow(/vela 2/);
  });

  it('lanza si la separación no es la de la configuración (velas de 1h con config de 4h)', () => {
    const hourly = timed(uptrendBars(5)).map((b, i) => ({ ...b, openTime: T0 + i * 3_600_000 }));
    expect(() => detectRegime(hourly)).toThrow(/vela 1/);
  });

  it('usa candleIntervalMs de la configuración: velas de 1h válidas con config de 1h', () => {
    const hourly = uptrendBars(5).map((b, i) => ({ ...b, openTime: T0 + i * 3_600_000 }));
    expect(() => detectRegime(hourly, parseRegimeConfig({ candleIntervalMs: 3_600_000 }))).not.toThrow();
  });

  it('la separación correcta es 4h exactas', () => {
    expect(FOUR_HOURS_MS).toBe(4 * 60 * 60 * 1000);
    expect(() => detectRegime(withBar(2, { openTime: T0 + 2 * FOUR_HOURS_MS + 1 }))).toThrow(/vela 2/);
  });

  it('una entrada inválida lanza antes de devolver nada (no se guarda a medias)', () => {
    let result: unknown;
    try {
      result = detectRegime(withBar(4, { close: Number.NaN }));
    } catch {
      result = 'threw';
    }
    expect(result).toBe('threw');
  });
});
