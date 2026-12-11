// Prueba `readHourlyTrend` (TB-43): ventana mínima, velas inválidas (hueco, desalineada, no finita), `closedAt`, bordes del ADX,
// dirección por EMAs (alcista, bajista, igualdades), independencia de la historia extra y coincidencia con `src/indicators/`.
import { describe, expect, it } from 'vitest';
import { parseHourlyRegimeConfig } from '../config/hourly-regime.js';
import { adx, ema } from '../indicators/index.js';
import { readHourlyTrend, type HourlyBar, type HourlyTrendReading } from './hourly.js';

const HOUR = 3_600_000;
const START = 480_000 * HOUR; // alineado a la hora (2024-11-02T00:00Z aprox.)

/** Pseudoaleatorio determinista en [-1, 1). */
function noiseAt(i: number, seed: number): number {
  const x = Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

/** Velas de 1h seguidas desde `start`: el cierre sale de `closeAt(i)` y el rango de cada vela es ±`range`. */
function makeBars(count: number, closeAt: (i: number) => number, range = 0.5, start = START): HourlyBar[] {
  return Array.from({ length: count }, (_, i) => {
    const close = closeAt(i);
    return { openTime: start + i * HOUR, high: close + range, low: close - range, close };
  });
}

const uptrend = (n = 1000) => makeBars(n, (i) => 100 + i * 0.5 + noiseAt(i, 1) * 0.2);
const downtrend = (n = 1000) => makeBars(n, (i) => 1000 - i * 0.5 + noiseAt(i, 2) * 0.2);
const flat = (n = 1000) => makeBars(n, () => 100);

function reading(bars: readonly HourlyBar[], config = parseHourlyRegimeConfig()): HourlyTrendReading {
  const result = readHourlyTrend(bars, config);
  if ('insufficient' in result) throw new Error('lectura insuficiente inesperada');
  return result;
}

describe('readHourlyTrend: ventana mínima', () => {
  it('con 999 velas devuelve insufficient', () => {
    expect(readHourlyTrend(uptrend(999))).toEqual({ insufficient: true });
  });

  it('con 0 velas devuelve insufficient', () => {
    expect(readHourlyTrend([])).toEqual({ insufficient: true });
  });

  it('con 1000 velas devuelve una lectura', () => {
    expect(readHourlyTrend(uptrend(1000))).not.toHaveProperty('insufficient');
  });

  it('respeta windowCandles de la configuración (800)', () => {
    const config = parseHourlyRegimeConfig({ windowCandles: 800 });
    expect(readHourlyTrend(uptrend(799), config)).toEqual({ insufficient: true });
    expect(readHourlyTrend(uptrend(800), config)).not.toHaveProperty('insufficient');
  });
});

describe('readHourlyTrend: velas inválidas', () => {
  it('un hueco en la ventana devuelve insufficient', () => {
    const bars = uptrend(1001);
    bars.splice(500, 1); // quedan 1000 velas pero falta una hora
    expect(bars).toHaveLength(1000);
    expect(readHourlyTrend(bars)).toEqual({ insufficient: true });
  });

  it('un hueco en la última posición devuelve insufficient', () => {
    const bars = uptrend(1000);
    const last = bars[999]!;
    bars[999] = { ...last, openTime: last.openTime + HOUR };
    expect(readHourlyTrend(bars)).toEqual({ insufficient: true });
  });

  it('una vela repetida (misma hora dos veces) devuelve insufficient', () => {
    const bars = uptrend(1000);
    bars[600] = { ...bars[599]! };
    expect(readHourlyTrend(bars)).toEqual({ insufficient: true });
  });

  it('velas desordenadas devuelven insufficient', () => {
    const bars = uptrend(1000);
    const a = bars[300]!;
    bars[300] = bars[301]!;
    bars[301] = a;
    expect(readHourlyTrend(bars)).toEqual({ insufficient: true });
  });

  it('una vela desalineada a la hora devuelve insufficient', () => {
    const bars = uptrend(1000);
    const shifted = bars.map((b) => ({ ...b, openTime: b.openTime + 60_000 }));
    expect(readHourlyTrend(shifted)).toEqual({ insufficient: true });
  });

  it('una sola vela desalineada en el medio devuelve insufficient', () => {
    const bars = uptrend(1000);
    bars[500] = { ...bars[500]!, openTime: bars[500]!.openTime + 1 };
    expect(readHourlyTrend(bars)).toEqual({ insufficient: true });
  });

  it.each(['close', 'high', 'low', 'openTime'] as const)('un NaN en %s devuelve insufficient', (field) => {
    const bars = uptrend(1000);
    bars[700] = { ...bars[700]!, [field]: Number.NaN };
    expect(readHourlyTrend(bars)).toEqual({ insufficient: true });
  });

  it('un Infinity en el cierre devuelve insufficient', () => {
    const bars = uptrend(1000);
    bars[999] = { ...bars[999]!, close: Number.POSITIVE_INFINITY, high: Number.POSITIVE_INFINITY };
    expect(readHourlyTrend(bars)).toEqual({ insufficient: true });
  });

  it('una vela con high menor que low o cierre fuera del rango devuelve insufficient', () => {
    const swapped = uptrend(1000);
    swapped[400] = { ...swapped[400]!, high: 10, low: 20, close: 15 };
    expect(readHourlyTrend(swapped)).toEqual({ insufficient: true });

    const closeAbove = uptrend(1000);
    closeAbove[400] = { ...closeAbove[400]!, close: closeAbove[400]!.high + 1 };
    expect(readHourlyTrend(closeAbove)).toEqual({ insufficient: true });
  });

  it('un defecto fuera de la ventana (en la historia vieja) no importa', () => {
    const bars = uptrend(1200);
    bars[10] = { ...bars[10]!, close: Number.NaN };
    bars.splice(50, 1);
    expect(readHourlyTrend(bars)).not.toHaveProperty('insufficient');
  });

  it('no modifica la lista que recibe', () => {
    const bars = uptrend(1200);
    const copy = bars.map((b) => ({ ...b }));
    readHourlyTrend(bars);
    expect(bars).toEqual(copy);
  });
});

describe('readHourlyTrend: closedAt y valores', () => {
  it('closedAt es el openTime de la última vela más 1 hora', () => {
    const bars = uptrend(1000);
    const expected = START + 999 * HOUR + HOUR;
    expect(reading(bars).closedAt).toBe(expected);
    expect(reading(bars).closedAt).toBe(bars[999]!.openTime + 3_600_000);
  });

  it('close es el cierre de la última vela', () => {
    const bars = uptrend(1000);
    expect(reading(bars).close).toBe(bars[999]!.close);
  });

  it('con precio constante: EMAs iguales al precio, ADX 0, régimen grid y dirección ninguna', () => {
    const r = reading(flat());
    expect(r.close).toBe(100);
    expect(r.emaFast).toBeCloseTo(100, 10);
    expect(r.emaSlow).toBeCloseTo(100, 10);
    expect(r.adx).toBe(0);
    expect(r.regime).toBe('grid');
    expect(r.direction).toBe('ninguna');
  });

  it('los valores coinciden con los de src/indicators/ sobre las últimas 1000 velas', () => {
    const bars = uptrend(1300);
    const window = bars.slice(-1000);
    const closes = window.map((b) => b.close);
    const r = reading(bars);
    expect(r.emaFast).toBe(ema(closes, 50)[999]);
    expect(r.emaSlow).toBe(ema(closes, 200)[999]);
    expect(r.adx).toBe(adx(window, 14)[999]);
  });

  it('usa los períodos de la configuración', () => {
    const bars = uptrend(1000);
    const closes = bars.map((b) => b.close);
    const r = reading(bars, parseHourlyRegimeConfig({ adxPeriod: 10, emaFastPeriod: 20, emaSlowPeriod: 100 }));
    expect(r.emaFast).toBe(ema(closes, 20)[999]);
    expect(r.emaSlow).toBe(ema(closes, 100)[999]);
    expect(r.adx).toBe(adx(bars, 10)[999]);
  });

  it('con historia extra al inicio da exactamente el mismo resultado', () => {
    const long = uptrend(2500);
    const exact = long.slice(-1000);
    const mid = long.slice(-1700);
    expect(readHourlyTrend(long)).toEqual(readHourlyTrend(exact));
    expect(readHourlyTrend(mid)).toEqual(readHourlyTrend(exact));
  });

  it('la historia extra distinta (otros precios antes de la ventana) no cambia el resultado', () => {
    const window = uptrend(1000).map((b, i) => ({ ...b, openTime: START + 500 * HOUR + i * HOUR }));
    const prefixA = makeBars(500, (i) => 50 + noiseAt(i, 9) * 30);
    const prefixB = makeBars(300, () => 5000).map((b, i) => ({ ...b, openTime: START + 200 * HOUR + i * HOUR }));
    const a = readHourlyTrend([...prefixA, ...window]);
    const b = readHourlyTrend([...prefixB, ...window]);
    expect(a).toEqual(b);
    expect(a).toEqual(readHourlyTrend(window));
  });
});

describe('readHourlyTrend: dirección', () => {
  it('tendencia alcista fuerte: dirección alcista y régimen tendencia', () => {
    const r = reading(uptrend());
    expect(r.direction).toBe('alcista');
    expect(r.regime).toBe('tendencia');
    expect(r.emaFast).toBeGreaterThan(r.emaSlow);
    expect(r.close).toBeGreaterThan(r.emaSlow);
  });

  it('tendencia bajista fuerte: dirección bajista y régimen tendencia', () => {
    const r = reading(downtrend());
    expect(r.direction).toBe('bajista');
    expect(r.regime).toBe('tendencia');
    expect(r.emaFast).toBeLessThan(r.emaSlow);
    expect(r.close).toBeLessThan(r.emaSlow);
  });

  it('EMA50 sobre EMA200 pero cierre bajo la EMA200: dirección ninguna', () => {
    const bars = makeBars(1000, (i) => (i < 999 ? 100 + i * 0.5 : 100 + 998 * 0.5 - 300));
    const r = reading(bars);
    expect(r.emaFast).toBeGreaterThan(r.emaSlow);
    expect(r.close).toBeLessThan(r.emaSlow);
    expect(r.direction).toBe('ninguna');
  });

  it('EMA50 bajo EMA200 pero cierre sobre la EMA200: dirección ninguna', () => {
    const bars = makeBars(1000, (i) => (i < 999 ? 1000 - i * 0.5 : 1000 - 998 * 0.5 + 300));
    const r = reading(bars);
    expect(r.emaFast).toBeLessThan(r.emaSlow);
    expect(r.close).toBeGreaterThan(r.emaSlow);
    expect(r.direction).toBe('ninguna');
  });

  it('EMA50 igual a EMA200 (precio constante): dirección ninguna', () => {
    const r = reading(flat());
    expect(r.emaFast).toBe(r.emaSlow);
    expect(r.direction).toBe('ninguna');
  });

  it('cierre igual a la EMA200 con EMA50 sobre la EMA200: dirección ninguna', () => {
    // El cierre último se fija en la EMA200 que da la serie sin él: se arma en dos pasos con la misma serie.
    const base = makeBars(1000, (i) => 100 + i * 0.5);
    const slowWithoutLast = ema(
      base.slice(0, 999).map((b) => b.close),
      200,
    )[998]!;
    // con alpha = 2/201, ema_t = alpha*c + (1-alpha)*prev; c = prev da ema_t = prev, o sea cierre == EMA200 exacta
    const bars = [...base.slice(0, 999), { openTime: base[999]!.openTime, high: slowWithoutLast + 0.5, low: slowWithoutLast - 0.5, close: slowWithoutLast }];
    const r = reading(bars);
    expect(r.emaFast).toBeGreaterThan(r.emaSlow);
    expect(r.close).toBeCloseTo(r.emaSlow, 9);
    expect(r.close).toBe(r.emaSlow);
    expect(r.direction).toBe("ninguna");
  });
});

describe('readHourlyTrend: bordes del ADX', () => {
  /** Serie con ruido de `amp` alrededor de una tendencia suave: el ADX baja al subir `amp`. */
  const noisy = (amp: number) =>
    makeBars(1000, (i) => 1000 + i * 0.3 + noiseAt(i, 5) * amp, 0.5 + amp * 0.5);

  /** Busca una amplitud cuyo ADX caiga en `[min, max)`. */
  function findAdxIn(min: number, max: number): HourlyBar[] {
    for (let amp = 0; amp <= 8; amp += 0.005) {
      const bars = noisy(amp);
      const value = adx(bars, 14)[999]!;
      if (value >= min && value < max) return bars;
    }
    throw new Error(`no se encontró una serie con ADX en [${min}, ${max})`);
  }

  it('ADX igual a adxTrendMin es tendencia (>=)', () => {
    const bars = noisy(8);
    const value = adx(bars, 14)[999]!;
    const config = parseHourlyRegimeConfig({ adxTrendMin: value, adxRangeMax: value - 1 });
    expect(reading(bars, config).adx).toBe(value);
    expect(reading(bars, config).regime).toBe('tendencia');
  });

  it('ADX apenas debajo de adxTrendMin y sobre adxRangeMax es ninguno', () => {
    const bars = noisy(8);
    const value = adx(bars, 14)[999]!;
    const config = parseHourlyRegimeConfig({ adxTrendMin: value + 1e-6, adxRangeMax: value - 1 });
    expect(reading(bars, config).regime).toBe('ninguno');
  });

  it('un ADX a 1e-12 de adxTrendMin cuenta como igual (tendencia) y a 1e-12 de adxRangeMax también (no es grid)', () => {
    const bars = noisy(8);
    const value = adx(bars, 14)[999]!;
    const trend = parseHourlyRegimeConfig({ adxTrendMin: value + 1e-12, adxRangeMax: value - 1 });
    expect(reading(bars, trend).regime).toBe('tendencia');
    const range = parseHourlyRegimeConfig({ adxTrendMin: value + 5, adxRangeMax: value + 1e-12 });
    expect(reading(bars, range).regime).toBe('ninguno');
  });

  it('ADX igual a adxRangeMax es ninguno (< estricto)', () => {
    const bars = noisy(8);
    const value = adx(bars, 14)[999]!;
    const config = parseHourlyRegimeConfig({ adxTrendMin: value + 5, adxRangeMax: value });
    expect(reading(bars, config).regime).toBe('ninguno');
  });

  it('ADX apenas debajo de adxRangeMax es grid', () => {
    const bars = noisy(8);
    const value = adx(bars, 14)[999]!;
    const config = parseHourlyRegimeConfig({ adxTrendMin: value + 5, adxRangeMax: value + 1e-6 });
    expect(reading(bars, config).regime).toBe('grid');
  });

  it('con adxTrendMin igual a adxRangeMax, el ADX igual a ese valor es tendencia', () => {
    const bars = noisy(8);
    const value = adx(bars, 14)[999]!;
    const config = parseHourlyRegimeConfig({ adxTrendMin: value, adxRangeMax: value });
    expect(reading(bars, config).regime).toBe('tendencia');
  });

  it('con los valores por defecto: ADX >= 25 es tendencia', () => {
    const bars = findAdxIn(25, 100);
    const r = reading(bars);
    expect(r.adx).toBeGreaterThanOrEqual(25);
    expect(r.regime).toBe('tendencia');
  });

  it('con los valores por defecto: ADX en [24, 25) y en [20, 21) es ninguno', () => {
    const justBelowTrend = reading(findAdxIn(24, 25));
    expect(justBelowTrend.adx).toBeLessThan(25);
    expect(justBelowTrend.regime).toBe('ninguno');

    const justAboveRange = reading(findAdxIn(20, 21));
    expect(justAboveRange.adx).toBeGreaterThanOrEqual(20);
    expect(justAboveRange.regime).toBe('ninguno');
  });

  it('con los valores por defecto: ADX en [19, 20) es grid', () => {
    const r = reading(findAdxIn(19, 20));
    expect(r.adx).toBeLessThan(20);
    expect(r.regime).toBe('grid');
  });

  it('con los valores por defecto: ADX en [10, 19) es grid', () => {
    expect(reading(findAdxIn(10, 19)).regime).toBe('grid');
  });
});
