// Prueba el contexto de las operaciones del motor intradía de la tendencia de 1h (TB-43, parte 6) de punta a punta: la franja del CEO en los
// bordes de 09:00 y 23:00 de Asunción (09:00 entra, 08:45 y 23:00 no), el día de la semana local cuando cambia el día respecto del UTC, y la
// tendencia diaria a favor, en contra, ninguna o sin datos con el canal Donchian de las velas de 1d reales de la serie; y que usa la última
// vela de 1d cerrada en la decisión, nunca el día en curso.
import { describe, expect, it } from 'vitest';
import { parseHourlyRegimeConfig } from '../config/hourly-regime.js';
import { parseTrendConfig } from '../config/trend.js';
import { INTERVAL_MS, type Candle } from '../exchange/types.js';
import {
  SYMBOL,
  candles5mFromLegs,
  mixedLegs,
  rawScenario,
  scenarioData,
  trendSpec,
  type Leg,
} from '../../tests/helpers/intraday-scenarios.js';
import { assembleIntradayData, type IntradayData } from './intraday-data.js';
import { runTrendBacktest, type TrendRunResult } from './intraday-engine.js';
import { localTimeOf } from './trend-context.js';

const DAY = INTERVAL_MS['1d'];
const stamp = (ms: number): string => new Date(ms).toISOString().slice(5, 16);

const looseHourly = parseHourlyRegimeConfig({ emaFastPeriod: 5, emaSlowPeriod: 20, windowCandles: 80, adxTrendMin: 1, adxRangeMax: 1 });

/** Zigzag alcista con una operación cada 6 h; `shift` velas de 5m más de historia corren todas las horas de entrada. */
function zigzag(shift: number): IntradayData {
  const legs: Leg[] = [{ candles: 1200 + shift, to: 130 }];
  let price = 130;
  for (let i = 0; i < 8; i += 1) {
    legs.push({ candles: 36, to: price - 3 }, { candles: 36, to: price + 1.5 });
    price += 1.5;
  }
  legs.push({ candles: 60, to: price });
  return scenarioData(candles5mFromLegs(legs));
}

function zigzagRun(shift: number): TrendRunResult {
  const data = zigzag(shift);
  const base = trendSpec(data, { risk: { maxConsecutiveLossesPerDay: 99, maxDailyLossPct: undefined } });
  return runTrendBacktest(data, { ...base, configs: { ...base.configs, hourly: looseHourly } });
}

/** El contexto de la operación que abre en `at` (`MM-DDTHH:MM` UTC). */
function contextAt(result: TrendRunResult, at: string): TrendRunResult['trades'][number]['context'] {
  const found = result.trades.find((t) => stamp(t.openedAt) === at);
  if (found === undefined) throw new Error(`no hay operación que abra a las ${at}: ${result.trades.map((t) => stamp(t.openedAt)).join(', ')}`);
  return found.context;
}

describe('franja del CEO en el contexto del motor (09:00 incluido, 23:00 excluido, hora de Asunción)', () => {
  it('una entrada a las 12:00 UTC (09:00 en Asunción) está en la franja y una a las 11:45 UTC (08:45) no', () => {
    const at0900 = contextAt(zigzagRun(57), '01-06T12:00');
    expect(at0900.asuncion.time).toBe('09:00');
    expect(at0900.inSchedule).toBe(true);
    const at0845 = contextAt(zigzagRun(54), '01-06T11:45');
    expect(at0845.asuncion.time).toBe('08:45');
    expect(at0845.inSchedule).toBe(false);
  });

  it('una entrada a las 02:00 UTC (23:00 en Asunción) no está en la franja y una a las 01:45 UTC (22:45) sí', () => {
    const at2300 = contextAt(zigzagRun(9), '01-06T02:00');
    expect(at2300.asuncion.time).toBe('23:00');
    expect(at2300.inSchedule).toBe(false);
    const at2245 = contextAt(zigzagRun(6), '01-06T01:45');
    expect(at2245.asuncion.time).toBe('22:45');
    expect(at2245.inSchedule).toBe(true);
  });

  it('la franja la mira en la hora de Asunción de cada fecha: 12:00 UTC es 09:00 en enero de 2024 y 08:00 en julio de 2022', () => {
    expect(localTimeOf(Date.UTC(2024, 0, 6, 12, 0), 'America/Asuncion').hour).toBe(9);
    expect(localTimeOf(Date.UTC(2022, 6, 6, 12, 0), 'America/Asuncion').hour).toBe(8);
  });
});

describe('día de la semana local en el cambio de día', () => {
  const result = zigzagRun(0);

  it('01:15 UTC del sábado es todavía el viernes 22:15 en Asunción y 07:15 UTC ya es sábado 04:15', () => {
    expect(contextAt(result, '01-06T01:15').asuncion).toEqual({ date: '2024-01-05', time: '22:15', hour: 22, weekday: 'viernes' });
    expect(contextAt(result, '01-06T07:15').asuncion).toEqual({ date: '2024-01-06', time: '04:15', hour: 4, weekday: 'sábado' });
  });

  it('el cambio de día local es a las 03:00 UTC: un milisegundo antes sigue el día anterior', () => {
    expect(localTimeOf(Date.UTC(2024, 0, 6, 2, 59, 59, 999), 'America/Asuncion')).toMatchObject({ date: '2024-01-05', time: '23:59', weekday: 'viernes' });
    expect(localTimeOf(Date.UTC(2024, 0, 6, 3, 0), 'America/Asuncion')).toMatchObject({ date: '2024-01-06', time: '00:00', weekday: 'sábado' });
    expect(localTimeOf(Date.UTC(2024, 0, 8, 2, 59), 'America/Asuncion').weekday).toBe('domingo'); // UTC ya es lunes
    expect(localTimeOf(Date.UTC(2024, 0, 8, 3, 0), 'America/Asuncion').weekday).toBe('lunes');
    expect(localTimeOf(Date.UTC(2024, 0, 10, 12, 0), 'America/Asuncion').weekday).toBe('miércoles');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Tendencia diaria con el canal Donchian real (3 días en vez de 50) sobre velas de 1d armadas a mano, del 25 de diciembre de 2023 al 6 de
// enero de 2024: los días 0 a 6 son planos (100, máximo 101, mínimo 99) y del 1 de enero en adelante lo que pida cada caso.
// ---------------------------------------------------------------------------------------------------------------------------------
const dailyConfig = parseTrendConfig({ donchianPeriod: 3, historyDays: 10 });
const DEC25 = Date.UTC(2023, 11, 25);

type Day = { high: number; low: number; close: number };
const flat: Day = { high: 101, low: 99, close: 100 };

/** Velas de 1d seguidas desde el 25 de diciembre; `days[i]` pisa la de `i` días después del 1 de enero (el 1 = índice 0). */
function dailyCandles(days: readonly Day[]): Candle[] {
  const candles: Candle[] = [];
  for (let i = 0; i < 7 + days.length; i += 1) {
    const d = i < 7 ? flat : (days[i - 7] ?? flat);
    const openTime = DEC25 + i * DAY;
    candles.push({ symbol: SYMBOL, interval: '1d', openTime, closeTime: openTime + DAY - 1, open: d.close, high: d.high, low: d.low, close: d.close, volume: 1, quoteVolume: 1, trades: 1 });
  }
  return candles;
}

function withDaily(candles1d: readonly Candle[]): TrendRunResult {
  const data = assembleIntradayData(SYMBOL, { ...rawScenario(candles5mFromLegs(mixedLegs)), candles1d }, dailyConfig);
  return runTrendBacktest(data, trendSpec(data));
}

const up: Day = { high: 106, low: 99, close: 105 }; // rompe por arriba el máximo de los 3 días anteriores (101)
const down: Day = { high: 101, low: 94, close: 95 }; // rompe por abajo el mínimo (99)
const crash: Day = { high: 106, low: 1, close: 1 }; // rompe por abajo el 5 de enero
const spike: Day = { high: 300, low: 99, close: 200 }; // rompe por arriba el 5 de enero

describe('tendencia diaria del contexto (canal Donchian de 3 días)', () => {
  it('con una ruptura alcista, las operaciones largas son a favor de la tendencia diaria', () => {
    const result = withDaily(dailyCandles([up, up, up, up]));
    expect(result.trades).toHaveLength(3);
    for (const t of result.trades) expect([t.context.dailyTrend, t.context.dailyTrendRelation]).toEqual(['alcista', 'a_favor']);
  });

  it('con una ruptura bajista, las operaciones largas son en contra de la tendencia diaria', () => {
    const result = withDaily(dailyCandles([down, down, down, down]));
    expect(result.trades).toHaveLength(3);
    for (const t of result.trades) expect([t.context.dailyTrend, t.context.dailyTrendRelation]).toEqual(['bajista', 'en_contra']);
  });

  it('sin ruptura del canal la tendencia diaria es ninguna y no tiene relación con el lado', () => {
    const result = withDaily(dailyCandles([flat, flat, flat, flat]));
    for (const t of result.trades) expect([t.context.dailyTrend, t.context.dailyTrendRelation]).toEqual(['ninguna', 'ninguna']);
  });

  it('sin velas de 1d cerradas, o con menos de las 4 seguidas que pide el canal, es sin_datos', () => {
    const none = withDaily([]);
    expect(none.trades).toHaveLength(3);
    for (const t of none.trades) expect([t.context.dailyTrend, t.context.dailyTrendRelation]).toEqual(['sin_datos', 'sin_datos']);
    const short = withDaily(dailyCandles([up, up, up, up]).slice(-3)); // 3 velas seguidas: faltan para el canal de 3 + 1
    for (const t of short.trades) expect(t.context.dailyTrend).toBe('sin_datos');
  });

  it('usa la última vela de 1d cerrada: el 5 de enero (en curso) con ruptura contraria no cuenta, ni a las 23:00', () => {
    const bullishUntilJan4 = withDaily(dailyCandles([up, up, up, up, crash]));
    expect(bullishUntilJan4.trades.map((t) => t.context.dailyTrend)).toEqual(['alcista', 'alcista', 'alcista']);
    const bearishUntilJan4 = withDaily(dailyCandles([down, down, down, down, spike]));
    expect(bearishUntilJan4.trades.map((t) => t.context.dailyTrend)).toEqual(['bajista', 'bajista', 'bajista']);
  });
});
