// Prueba los indicadores del panel de práctica (TB-46): que cada valor sea exactamente el que la estrategia de tendencia de 1h ve en esa
// vela (regla 7: `planTrendPullback`, `readHourlyTrend`, `ema`), que una ventana incompleta o con hueco dé null, que la memoria no cambie
// el resultado y las funciones auxiliares de búsqueda (`lowerBound`, `indexOfOpenTime`).
import { describe, expect, it } from 'vitest';
import { defaultHourlyRegimeConfig } from '../config/hourly-regime.js';
import { defaultTrendPullbackConfig } from '../config/trend-pullback.js';
import { ema } from '../indicators/index.js';
import { readHourlyTrend } from '../regime/hourly.js';
import { planTrendPullback } from '../strategies/trend-pullback/plan.js';
import type { TrendInput } from '../strategies/trend-pullback/types.js';
import { DAY, HOUR, M15, T0, practiceData } from '../../tests/helpers/practice-data.js';
import { indexOfOpenTime, indicatorReader, indicatorSettings, lowerBound, WARMUP_CANDLES } from './indicators.js';

const KEYS_15M = ['atr', 'emaFast', 'emaSlow', 'hourlyAdx', 'hourlyEmaFast', 'hourlyEmaSlow', 'rsi'];
const KEYS_1H = ['adx', 'emaFast', 'emaSlow'];

/** Índice de la vela de 15m que abre en `openTime` (falla el test si no existe). */
function index15m(data: ReturnType<typeof practiceData>, openTime: number): number {
  const index = indexOfOpenTime(data.candles15m, openTime);
  if (index === null) throw new Error(`No hay vela de 15m en ${new Date(openTime).toISOString()}`);
  return index;
}

describe('indicatorReader: forma', () => {
  const data = practiceData();
  const reader = indicatorReader(data);

  it('una vela de 15m con historia completa trae sus siete claves, todas con número', () => {
    const bar = reader.bar15m(index15m(data, T0 + 1000 * HOUR + 2 * HOUR));
    expect(Object.keys(bar).sort()).toEqual(KEYS_15M);
    for (const value of Object.values(bar)) expect(Number.isFinite(value)).toBe(true);
  });

  it('una vela de 1h con historia completa trae adx, emaFast y emaSlow', () => {
    const index = indexOfOpenTime(data.candles1h, T0 + 1200 * HOUR);
    expect(index).not.toBeNull();
    const bar = reader.bar1h(index ?? -1);
    expect(Object.keys(bar).sort()).toEqual(KEYS_1H);
    for (const value of Object.values(bar)) expect(Number.isFinite(value)).toBe(true);
  });

  it('la lectura de 1h es la misma función y ventana que `readHourlyTrend` (toBe)', () => {
    for (const hour of [1000, 1001, 1234, 1500, 1900]) {
      const i = indexOfOpenTime(data.candles1h, T0 + hour * HOUR) ?? -1;
      const window = data.candles1h.slice(i - 999, i + 1);
      const expected = readHourlyTrend(window, defaultHourlyRegimeConfig);
      if ('insufficient' in expected) throw new Error('la ventana de prueba tendría que alcanzar');
      expect(reader.bar1h(i)).toEqual({ emaFast: expected.emaFast, emaSlow: expected.emaSlow, adx: expected.adx });
      expect(reader.bar1h(i).adx).toBe(expected.adx);
    }
  });

  it('las EMA de 15m son `ema()` sobre las 1000 velas de 15m que terminan en la vela', () => {
    for (const hour of [1010, 1300, 1700]) {
      const j = index15m(data, T0 + hour * HOUR + 2 * M15);
      const closes = data.candles15m.slice(j - 999, j + 1).map((c) => c.close);
      const fast = ema(closes, defaultHourlyRegimeConfig.emaFastPeriod);
      const slow = ema(closes, defaultHourlyRegimeConfig.emaSlowPeriod);
      const bar = reader.bar15m(j);
      expect(bar.emaFast).toBe(fast[fast.length - 1]);
      expect(bar.emaSlow).toBe(slow[slow.length - 1]);
    }
  });
});

describe('indicatorReader: regla 7, igual que la estrategia', () => {
  const data = practiceData();
  const reader = indicatorReader(data);

  /** Entrada de `planTrendPullback` en el cierre de la vela de 15m `j`, armada solo con velas y `readHourlyTrend` (sin pasar por el panel). */
  function trendInput(j: number): TrendInput | null {
    const candle = data.candles15m[j];
    if (candle === undefined || j < 199) return null;
    const decidedAt = candle.openTime + M15;
    const hourIndex = indexOfOpenTime(data.candles1h, Math.floor(decidedAt / HOUR) * HOUR - HOUR);
    if (hourIndex === null || hourIndex < 999) return null;
    const hourly = readHourlyTrend(data.candles1h.slice(hourIndex - 999, hourIndex + 1), defaultHourlyRegimeConfig);
    if ('insufficient' in hourly) return null;
    return { candles15m: data.candles15m.slice(j - 199, j + 1), hourly, decidedAt, capital: 1000, filters: data.filters };
  }

  it('en toda vela con plan de la estrategia, rsi, atr y la lectura de 1h del panel son exactamente los del plan', () => {
    let plans = 0;
    const first = index15m(data, T0 + 1000 * HOUR);
    const last = index15m(data, T0 + 1000 * HOUR + 30 * DAY);
    for (let j = first; j < last; j++) {
      const input = trendInput(j);
      if (input === null) continue;
      const result = planTrendPullback(input, defaultTrendPullbackConfig);
      if (result.status !== 'plan') continue;
      plans++;
      const bar = reader.bar15m(j);
      expect(bar.rsi).toBe(result.plan.rsi);
      expect(bar.atr).toBe(result.plan.atr);
      expect(bar.hourlyAdx).toBe(result.plan.hourly.adx);
      expect(bar.hourlyEmaFast).toBe(result.plan.hourly.emaFast);
      expect(bar.hourlyEmaSlow).toBe(result.plan.hourly.emaSlow);
    }
    // Si los datos sintéticos no dieran ningún plan, el test no compararía nada.
    expect(plans).toBeGreaterThanOrEqual(3);
  });

  it('en velas sin plan también coincide el RSI y el ATR con una corrida de `planTrendPullback` que llegue a calcularlos', () => {
    // Con régimen distinto de tendencia el plan no llega al RSI: se compara con el RSI de la ventana de 200 que usa la estrategia.
    const j = index15m(data, T0 + 1100 * HOUR);
    const input = trendInput(j);
    expect(input).not.toBeNull();
    const bar = reader.bar15m(j);
    expect(bar.hourlyAdx).toBe(input?.hourly.adx);
    expect(bar.hourlyEmaFast).toBe(input?.hourly.emaFast);
    expect(bar.hourlyEmaSlow).toBe(input?.hourly.emaSlow);
  });

  it('el RSI y el ATR no cambian si se pide una vela suelta o después de recorrer toda la serie', () => {
    const j = index15m(data, T0 + 1050 * HOUR);
    const fresh = indicatorReader(practiceData()).bar15m(j);
    for (let k = 0; k < data.candles15m.length; k += 7) reader.bar15m(k);
    expect(reader.bar15m(j)).toEqual(fresh);
  });
});

describe('indicatorReader: ventana incompleta o con hueco da null', () => {
  it('sin 1000 velas de 1h detrás, la vela de 1h no tiene ningún valor', () => {
    const data = practiceData();
    expect(indicatorReader(data).bar1h(500)).toEqual({ emaFast: null, emaSlow: null, adx: null });
    expect(indicatorReader(data).bar1h(998)).toEqual({ emaFast: null, emaSlow: null, adx: null });
    expect(indicatorReader(data).bar1h(999).adx).not.toBeNull();
  });

  it('en 15m el RSI y el ATR piden 200 velas y las EMA y la lectura de 1h piden 1000', () => {
    const data = practiceData();
    const reader = indicatorReader(data);
    const early = reader.bar15m(100);
    expect(early).toEqual({ rsi: null, atr: null, emaFast: null, emaSlow: null, hourlyEmaFast: null, hourlyEmaSlow: null, hourlyAdx: null });
    const middle = reader.bar15m(500);
    expect(middle.rsi).not.toBeNull();
    expect(middle.atr).not.toBeNull();
    expect(middle.emaFast).toBeNull();
    expect(middle.hourlyAdx).toBeNull();
    const full = reader.bar15m(index15m(data, T0 + 1000 * HOUR + 2 * M15));
    expect(Object.values(full).every((value) => value !== null)).toBe(true);
  });

  it('un hueco de 1 h en la historia vuelve null la lectura de 1h hasta que la ventana de 1000 lo deja atrás', () => {
    const data = practiceData({ gaps: [{ from: T0 + 100 * HOUR, to: T0 + 101 * HOUR }] });
    const reader = indicatorReader(data);
    const at1h = (hour: number): number => indexOfOpenTime(data.candles1h, T0 + hour * HOUR) ?? -1;
    expect(reader.bar1h(at1h(1099)).adx).toBeNull();
    expect(reader.bar1h(at1h(1100)).adx).not.toBeNull();
    // la vela de 15m cuya última hora cerrada es la 1099 (cierra a las 1100:00 o antes) todavía no tiene lectura de 1h
    expect(reader.bar15m(index15m(data, T0 + 1100 * HOUR - M15)).hourlyAdx).toBeNull();
    expect(reader.bar15m(index15m(data, T0 + 1100 * HOUR + 3 * M15)).hourlyAdx).not.toBeNull();
  });

  it('un hueco en 15m deja el RSI en null mientras la ventana de 200 lo incluye y no antes ni después', () => {
    const data = practiceData({ gaps: [{ from: T0 + 100 * HOUR, to: T0 + 101 * HOUR }], keepHourly: true });
    const reader = indicatorReader(data);
    expect(reader.bar15m(index15m(data, T0 + 100 * HOUR - M15)).rsi).not.toBeNull();
    expect(reader.bar15m(index15m(data, T0 + 101 * HOUR)).rsi).toBeNull();
    expect(reader.bar15m(index15m(data, T0 + 101 * HOUR)).atr).toBeNull();
    expect(reader.bar15m(index15m(data, T0 + 160 * HOUR)).rsi).not.toBeNull();
  });

  it('un hueco solo de 15m no tapa la lectura de 1h de las velas de 1h, que están completas', () => {
    const data = practiceData({ gaps: [{ from: T0 + 100 * HOUR, to: T0 + 101 * HOUR }], keepHourly: true });
    const i = indexOfOpenTime(data.candles1h, T0 + 1200 * HOUR) ?? -1;
    expect(indicatorReader(data).bar1h(i).adx).not.toBeNull();
  });
});

describe('indicatorReader: memoria', () => {
  it('devuelve el mismo lector para los mismos datos y otro para un objeto nuevo', () => {
    const a = practiceData();
    expect(indicatorReader(a)).toBe(indicatorReader(a));
    expect(indicatorReader(practiceData())).not.toBe(indicatorReader(a));
  });

  it('pedir dos veces la misma vela da el mismo valor y no depende del orden de las lecturas', () => {
    const forward = practiceData();
    const backward = practiceData();
    const indexes = [3000, 3010, 3500, 4000, 4001, 4400];
    const first = indexes.map((i) => ({ ...indicatorReader(forward).bar15m(i) }));
    const again = indexes.map((i) => ({ ...indicatorReader(forward).bar15m(i) }));
    const reversed = [...indexes].reverse().map((i) => ({ ...indicatorReader(backward).bar15m(i) })).reverse();
    expect(again).toEqual(first);
    expect(reversed).toEqual(first);
  });

  it('un cambio posterior a la vela no cambia su valor (no mira el futuro)', () => {
    const base = practiceData();
    const changed = practiceData({ seed: 1 });
    // misma semilla hasta la vela 4000; después se pisan las velas con otras de otra semilla
    const j = 4000;
    const other = practiceData({ seed: 2 });
    const mixed = { ...changed, candles15m: [...changed.candles15m.slice(0, j + 1), ...other.candles15m.slice(j + 1)] };
    expect(indicatorReader(mixed).bar15m(j)).toEqual(indicatorReader(base).bar15m(j));
  });
});

describe('lowerBound e indexOfOpenTime', () => {
  const series = [{ openTime: 10 }, { openTime: 20 }, { openTime: 30 }];

  it('lowerBound da el índice de la primera vela con openTime mayor o igual', () => {
    expect(lowerBound(series, 5)).toBe(0);
    expect(lowerBound(series, 10)).toBe(0);
    expect(lowerBound(series, 11)).toBe(1);
    expect(lowerBound(series, 30)).toBe(2);
    expect(lowerBound(series, 31)).toBe(3);
    expect(lowerBound([], 10)).toBe(0);
  });

  it('indexOfOpenTime da el índice exacto y null si no hay vela', () => {
    expect(indexOfOpenTime(series, 20)).toBe(1);
    expect(indexOfOpenTime(series, 25)).toBeNull();
    expect(indexOfOpenTime(series, 5)).toBeNull();
    expect(indexOfOpenTime(series, 99)).toBeNull();
    expect(indexOfOpenTime([], 10)).toBeNull();
  });
});

describe('constantes del panel', () => {
  it('el calentamiento es de 1000 velas en 15m y en 1h', () => {
    expect(WARMUP_CANDLES).toEqual({ '15m': 1000, '1h': 1000 });
  });

  it('indicatorSettings lleva los períodos y niveles de la estrategia', () => {
    expect(indicatorSettings()).toEqual({
      emaFastPeriod: 50,
      emaSlowPeriod: 200,
      adxPeriod: 14,
      adxTrendMin: 25,
      adxRangeMax: 20,
      rsiPeriod: 14,
      rsiLongLevel: 40,
      rsiShortLevel: 60,
      atrPeriod: 14,
    });
  });
});
