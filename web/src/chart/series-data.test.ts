// Prueba los datos de las series de los gráficos: velas y puntos por línea, indicadores null como huecos, orden y el índice de horas (`m`) con su respaldo.
import { describe, expect, it } from 'vitest';
import type { Bar15m, Bar1h } from '../../../src/practice/contract';
import { createClockIndex, toCandle, toPoint, toSeries15m, toSeries1h } from './series-data';

const bar15 = (t: number, m: number, over: Partial<Bar15m['indicators']> = {}): Bar15m => ({
  t,
  m,
  o: 100,
  h: 110,
  l: 90,
  c: 105,
  indicators: { rsi: 55, atr: 3, emaFast: 101, emaSlow: 99, ...over },
});
const bar1 = (t: number, m: number, over: Partial<Bar1h['indicators']> = {}): Bar1h => ({
  t,
  m,
  o: 100,
  h: 110,
  l: 90,
  c: 105,
  indicators: { emaFast: 101, emaSlow: 99, adx: 27, ...over },
});

describe('toCandle', () => {
  it('pasa t, o, h, l, c a time, open, high, low, close', () => {
    expect(toCandle(bar15(900, 0))).toEqual({ time: 900, open: 100, high: 110, low: 90, close: 105 });
  });
});

describe('toPoint', () => {
  it('con valor da {time, value}', () => {
    expect(toPoint(900, 42)).toEqual({ time: 900, value: 42 });
  });
  it('conserva el cero como valor', () => {
    expect(toPoint(900, 0)).toEqual({ time: 900, value: 0 });
  });
  it('con null da solo {time}, sin value', () => {
    const p = toPoint(900, null);
    expect(p).toEqual({ time: 900 });
    expect('value' in p).toBe(false);
  });
});

describe('toSeries15m', () => {
  it('da una vela y un punto por línea por cada vela, en el mismo orden', () => {
    const s = toSeries15m([bar15(900, 15), bar15(1800, 30, { rsi: 61 }), bar15(2700, 45)]);
    expect(s.candles.map((c) => c.time)).toEqual([900, 1800, 2700]);
    expect(s.emaFast).toHaveLength(3);
    expect(s.emaSlow).toHaveLength(3);
    expect(s.rsi).toEqual([
      { time: 900, value: 55 },
      { time: 1800, value: 61 },
      { time: 2700, value: 55 },
    ]);
  });
  it('un indicador null queda como hueco solo en esa línea', () => {
    const s = toSeries15m([bar15(900, 15, { rsi: null, emaSlow: null }), bar15(1800, 30)]);
    expect(s.rsi[0]).toEqual({ time: 900 });
    expect(s.emaSlow[0]).toEqual({ time: 900 });
    expect(s.emaFast[0]).toEqual({ time: 900, value: 101 });
    expect(s.rsi[1]).toEqual({ time: 1800, value: 55 });
  });
  it('una lista vacía da series vacías', () => {
    const s = toSeries15m([]);
    expect(s).toEqual({ candles: [], emaFast: [], emaSlow: [], rsi: [] });
  });
});

describe('toSeries1h', () => {
  it('da una vela y un punto por línea, con el ADX', () => {
    const s = toSeries1h([bar1(3600, 60), bar1(7200, 120, { adx: null })]);
    expect(s.candles).toHaveLength(2);
    expect(s.emaFast).toHaveLength(2);
    expect(s.emaSlow).toHaveLength(2);
    expect(s.adx).toEqual([{ time: 3600, value: 27 }, { time: 7200 }]);
  });
});

describe('createClockIndex', () => {
  it('usa m del servidor para el rótulo', () => {
    const idx = createClockIndex();
    idx.add([bar15(946684800 + 76500, 1275)]);
    expect(idx.label(946684800 + 76500)).toBe('21:15');
  });
  it('con un cambio de horario el rótulo salta una hora aunque t no salte', () => {
    const idx = createClockIndex();
    const base = 946684800 + 3600 * 10;
    idx.add([bar1(base, 10 * 60), bar1(base + 3600, 12 * 60)]); // t sigue de a 3600 y m salta de 10:00 a 12:00
    expect(idx.label(base)).toBe('10:00');
    expect(idx.label(base + 3600)).toBe('12:00');
  });
  it('sin m cae en clock(t)', () => {
    const idx = createClockIndex();
    expect(idx.label(946684800 + 76500)).toBe('21:15');
    expect(idx.label(-900)).toBe('23:45');
  });
  it('m vale aunque sea 0 (medianoche)', () => {
    const idx = createClockIndex();
    idx.add([bar15(946684800 + 900, 0)]);
    expect(idx.label(946684800 + 900)).toBe('00:00');
  });
  it('add vuelve a anotar el mismo t con el m nuevo', () => {
    const idx = createClockIndex();
    idx.add([bar15(900, 100)]);
    idx.add([bar15(900, 200)]);
    expect(idx.label(900)).toBe('03:20');
  });
  it('clear descarta todo y vuelve al respaldo', () => {
    const idx = createClockIndex();
    idx.add([bar15(900, 600)]);
    idx.clear();
    expect(idx.label(900)).toBe('00:15');
  });
});
