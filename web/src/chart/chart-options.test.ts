// Prueba las opciones de los gráficos: los formateadores de tiempo nunca muestran fechas (solo hh:mm), la mira, los rótulos de los paneles y los niveles de los indicadores.
import { TickMarkType } from 'lightweight-charts';
import { describe, expect, it } from 'vitest';
import type { Bar15m, IndicatorSettings } from '../../../src/practice/contract';
import { chartOptions, createTimeFormatters, indicatorLevels, levelLine, paneTitles } from './chart-options';
import { formatPrice } from '../format/numbers';
import { createClockIndex } from './series-data';

const ANCHOR = 946684800;
const settings: IndicatorSettings = {
  emaFastPeriod: 50,
  emaSlowPeriod: 200,
  adxPeriod: 14,
  adxTrendMin: 25,
  adxRangeMax: 20,
  rsiPeriod: 14,
  rsiLongLevel: 40,
  rsiShortLevel: 60,
  atrPeriod: 14,
};
const bar = (t: number, m: number): Bar15m => ({ t, m, o: 1, h: 1, l: 1, c: 1, indicators: { rsi: null, atr: null, emaFast: null, emaSlow: null } });
const ALL_TYPES = [TickMarkType.Year, TickMarkType.Month, TickMarkType.DayOfMonth, TickMarkType.Time, TickMarkType.TimeWithSeconds];
// ningún año ni nombre de mes (en es-PY o en inglés)
const DATE_WORDS = /(19|20)\d\d|ene|feb|mar(?!\w)|abr|may|jun|jul|ago|sep|oct|nov|dic|jan|apr|aug|dec/i;

describe('createTimeFormatters', () => {
  const startT = ANCHOR + 76500 - 900 * 37; // la vela de las 21:15 es la +37
  const index = createClockIndex();
  index.add([bar(ANCHOR + 76500, 1275), bar(ANCHOR + 75600, 1260)]);
  const f = createTimeFormatters(index, () => startT);

  it('tick devuelve hh:mm para todos los tipos de marca', () => {
    for (const type of ALL_TYPES) expect(f.tick((ANCHOR + 76500) as never, type, 'es-PY')).toMatch(/^\d\d:\d\d$/);
  });
  it('tick con t en cortes de día, de mes y de año devuelve hh:mm', () => {
    const cuts = [ANCHOR, ANCHOR + 86400, ANCHOR + 86400 * 31, ANCHOR + 86400 * 366, ANCHOR - 86400];
    for (const t of cuts) for (const type of ALL_TYPES) expect(f.tick(t as never, type, 'es-PY')).toMatch(/^\d\d:\d\d$/);
  });
  it('tick da la hora de m', () => {
    expect(f.tick((ANCHOR + 76500) as never, TickMarkType.Time, 'es-PY')).toBe('21:15');
  });
  it('la mira de 15m da "vela +37 · 21:15"', () => {
    expect(f.crosshair15m((ANCHOR + 76500) as never)).toBe('vela +37 · 21:15');
  });
  it('la mira de 15m muestra 0 en el inicio y negativo en el historial', () => {
    expect(f.crosshair15m(startT as never)).toMatch(/^vela 0 · \d\d:\d\d$/);
    expect(f.crosshair15m((startT - 900 * 12) as never)).toMatch(/^vela -12 · \d\d:\d\d$/);
  });
  it('la mira de 1h da "21:00"', () => {
    const idx = createClockIndex();
    idx.add([bar(ANCHOR + 75600, 1260)]);
    const g = createTimeFormatters(idx, () => startT);
    expect(g.crosshair1h((ANCHOR + 75600) as never)).toBe('21:00');
  });
  it('lee startBarT en cada llamada (cambia al recargar la sesión)', () => {
    let start = startT;
    const g = createTimeFormatters(index, () => start);
    expect(g.crosshair15m((ANCHOR + 76500) as never)).toBe('vela +37 · 21:15');
    start = ANCHOR + 76500;
    expect(g.crosshair15m((ANCHOR + 76500) as never)).toBe('vela 0 · 21:15');
  });
  it('un tiempo que no es número no muestra undefined ni una fecha', () => {
    const text = f.tick('2000-01-01', TickMarkType.Year, 'es-PY');
    expect(text).toMatch(/^\d\d:\d\d$/);
    expect(f.crosshair1h({ year: 2000, month: 1, day: 1 })).toMatch(/^\d\d:\d\d$/);
  });

  it('ningún formateador muestra un año ni un mes en miles de t al azar', () => {
    const idx = createClockIndex();
    let seed = 12345;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const ts: number[] = [];
    for (let i = 0; i < 5000; i++) ts.push(Math.floor((rand() - 0.2) * 86400 * 800)); // de -160 a +640 días del ancla
    idx.add(ts.filter((_, i) => i % 2 === 0).map((t) => bar(t + ANCHOR, Math.floor(rand() * 1440))));
    const g = createTimeFormatters(idx, () => ANCHOR);
    for (const t of ts) {
      const time = (ANCHOR + t) as never;
      const out = [g.crosshair15m(time), g.crosshair1h(time), ...ALL_TYPES.map((type) => g.tick(time, type, 'es-PY') as string)];
      for (const text of out) {
        // el número de vela puede tener 4 o más cifras: se mira solo la parte de la hora
        const hour = text.replace(/^vela [+-]?\d+ · /, '');
        expect(hour).toMatch(/^\d\d:\d\d$/);
        expect(hour).not.toMatch(DATE_WORDS);
      }
    }
  });
});

describe('chartOptions', () => {
  it('conecta los formateadores y el locale es-PY, y no muestra la atribución dentro del gráfico', () => {
    const tick = () => '00:00';
    const cross = () => 'x';
    const o = chartOptions(cross, tick);
    expect(o.timeScale?.tickMarkFormatter).toBe(tick);
    expect(o.localization?.timeFormatter).toBe(cross);
    expect(o.localization?.locale).toBe('es-PY');
    expect(o.layout?.attributionLogo).toBe(false);
  });
  it('formatea los precios del eje con el formato es-PY', () => {
    const o = chartOptions(() => '', () => '');
    expect(o.localization?.priceFormatter).toBe(formatPrice);
    expect(formatPrice(67250)).toBe('67.250,00');
  });
});

describe('indicatorLevels', () => {
  it('toma los niveles del contrato: RSI 40 y 60, ADX 25', () => {
    expect(indicatorLevels(settings)).toEqual({ rsi: [40, 60], adx: [25] });
  });
  it('sigue los ajustes del servidor y no valores fijos', () => {
    expect(indicatorLevels({ ...settings, rsiLongLevel: 30, rsiShortLevel: 70, adxTrendMin: 20 })).toEqual({ rsi: [30, 70], adx: [20] });
  });
});

describe('levelLine', () => {
  it('rotula la línea con el número', () => {
    const l = levelLine(40);
    expect(l.price).toBe(40);
    expect(l.title).toBe('40');
    expect(l.axisLabelVisible).toBe(true);
  });
});

describe('paneTitles', () => {
  it('arma los rótulos con los períodos del contrato', () => {
    expect(paneTitles(settings)).toEqual({
      ema15m: ['EMA 50 (15m)', 'EMA 200 (15m)'],
      rsi: 'RSI 14 (15m)',
      title1h: 'BTCUSDT 1h · solo velas cerradas',
      ema1h: ['EMA 50 (1h)', 'EMA 200 (1h)'],
      adx: 'ADX 14 (1h)',
    });
  });
  it('usa otros períodos si el servidor los cambia', () => {
    const t = paneTitles({ ...settings, emaFastPeriod: 20, rsiPeriod: 7, adxPeriod: 10 });
    expect(t.ema15m[0]).toBe('EMA 20 (15m)');
    expect(t.rsi).toBe('RSI 7 (15m)');
    expect(t.adx).toBe('ADX 10 (1h)');
  });
});
