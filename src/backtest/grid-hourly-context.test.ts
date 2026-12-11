// Prueba el contexto de cada grid de 1h (TB-44, parte 8): `buildGridHourlyContext` y `lastAtr`. La hora y el día en Asunción salen de la
// apertura (`openedAt`) con el horario de verano de cada año; `inSchedule` en los bordes de 09:00 (incluido) y 23:00 (excluido); la duración;
// el ATR de 1h en % del cierre de la decisión y su cuenta a mano (Wilder); y la lectura de Donchian 1d tal como llegó (el grid es neutral: no
// hay "a favor" ni "en contra"). Los valores esperados están escritos a mano.
import { describe, expect, it } from 'vitest';
import { defaultGridHourlyConfig } from '../config/grid-hourly.js';
import type { DailyTrendReading } from '../strategies/dca/types.js';
import type { HourlyGridPlan } from '../strategies/grid-hourly/types.js';
import { buildGridHourlyContext, lastAtr, type GridHourlyContextInput } from './grid-hourly-context.js';
import type { HourlyGridClosed } from './grid-hourly-sim.js';

const MIN = 60_000;

const plan: HourlyGridPlan = {
  symbol: 'BTCUSDT',
  decidedAt: Date.UTC(2025, 6, 15, 11, 0),
  lowerPrice: 100,
  upperPrice: 102,
  rangeWidthPct: 0.02,
  decisionClose: 101,
  grids: 4,
  levels: [100, 100.5, 101, 101.5, 102],
  quantityPerGrid: 0.6,
  notional: 241.8,
  leverage: 3,
  gridCapitalUsdt: 100,
  riskUsdt: 1.5,
  stopLossUsdt: -1.5,
  takeProfitUsdt: 3,
  maxLossUsdt: 1.8,
  makerFeeRate: 0.0002,
  hourly: { closedAt: Date.UTC(2025, 6, 15, 11, 0), close: 101, adx: 13.7, emaFast: 101, emaSlow: 101, regime: 'grid', direction: 'ninguna' },
  rangeWindowHours: 48,
};

function closedAt(openedAt: number, minutes: number, overrides: Partial<HourlyGridClosed> = {}): HourlyGridClosed {
  return {
    strategy: 'grid1h',
    symbol: 'BTCUSDT',
    side: 'neutral',
    openedAt,
    closedAt: openedAt + minutes * MIN,
    exitReason: 'take_profit',
    exitPrice: 101,
    riskUsdt: 1.5,
    grossPnlUsdt: 3.3,
    feesUsdt: 0.27,
    fundingUsdt: -0.04,
    netPnlUsdt: 2.99,
    rMultiple: 2,
    filledOrders: 22,
    totalOrders: 4,
    cycles: 11,
    ...overrides,
  };
}

function build(openedAt: number, overrides: Partial<GridHourlyContextInput> = {}, minutes = 90) {
  return buildGridHourlyContext({
    plan,
    closed: closedAt(openedAt, minutes),
    schedule: defaultGridHourlyConfig.schedule,
    dailyTrend: 'sin_datos',
    fundingRateAtDecision: 0.0001,
    atr1h: 2,
    ...overrides,
  });
}

describe('hora de Asunción de la apertura', () => {
  it('sale de openedAt (no de la decisión ni del cierre) y da fecha, hora, minuto y día de la semana', () => {
    // 12:00 UTC del martes 15 de julio de 2025 = 09:00 en Asunción (UTC-3 todo el año desde octubre de 2024). Cierra 20 h después.
    const context = build(Date.UTC(2025, 6, 15, 12, 0), {}, 20 * 60);
    expect(context.asuncion).toEqual({ date: '2025-07-15', time: '09:00', hour: 9, weekday: 'martes' });
  });

  it('la fecha local cambia con la hora: 02:30 UTC es la noche anterior en Asunción', () => {
    // 02:30 UTC del miércoles 16 de julio = 23:30 del martes 15.
    const context = build(Date.UTC(2025, 6, 16, 2, 30));
    expect(context.asuncion).toEqual({ date: '2025-07-15', time: '23:30', hour: 23, weekday: 'martes' });
  });

  it('usa el horario de cada año: en julio de 2022 Asunción estaba en UTC-4, en enero de 2022 en UTC-3 (verano)', () => {
    expect(build(Date.UTC(2022, 6, 15, 12, 0)).asuncion).toMatchObject({ date: '2022-07-15', time: '08:00', hour: 8 });
    expect(build(Date.UTC(2022, 0, 15, 12, 0)).asuncion).toMatchObject({ date: '2022-01-15', time: '09:00', hour: 9 });
  });
});

describe('franja del CEO (09:00 incluido, 23:00 excluido, hora de Asunción)', () => {
  it.each([
    ['08:59', Date.UTC(2025, 6, 15, 11, 59), false],
    ['09:00', Date.UTC(2025, 6, 15, 12, 0), true],
    ['12:30', Date.UTC(2025, 6, 15, 15, 30), true],
    ['22:59', Date.UTC(2025, 6, 16, 1, 59), true],
    ['23:00', Date.UTC(2025, 6, 16, 2, 0), false],
    ['00:00', Date.UTC(2025, 6, 15, 3, 0), false],
  ])('a las %s de Asunción inSchedule es %s', (_name, openedAt, expected) => {
    expect(build(openedAt).inSchedule).toBe(expected);
  });

  it('respeta la franja que trae la configuración', () => {
    const schedule = { timeZone: 'America/Asuncion', fromHour: 10, toHour: 12 };
    expect(build(Date.UTC(2025, 6, 15, 12, 0), { schedule }).inSchedule).toBe(false); // 09:00
    expect(build(Date.UTC(2025, 6, 15, 13, 0), { schedule }).inSchedule).toBe(true); // 10:00
    expect(build(Date.UTC(2025, 6, 15, 15, 0), { schedule }).inSchedule).toBe(false); // 12:00, excluido
  });
});

describe('duración', () => {
  const opened = Date.UTC(2025, 6, 15, 12, 0);

  it('son los minutos entre la apertura y el cierre, y esa cantidad ÷ 60 en horas', () => {
    const context = build(opened, {}, 90);
    expect(context.durationMinutes).toBe(90);
    expect(context.durationHours).toBe(1.5);
  });

  it('una duración que no es hora entera queda con decimales: 20 minutos son 1/3 de hora', () => {
    const context = build(opened, {}, 20);
    expect(context.durationMinutes).toBe(20);
    expect(context.durationHours).toBeCloseTo(1 / 3, 12);
  });

  it('un grid que cierra en la misma apertura dura 0', () => {
    expect(build(opened, {}, 0).durationMinutes).toBe(0);
  });
});

describe('ATR de 1h', () => {
  it('atr1hPct es el ATR dividido por el cierre de la decisión (2 ÷ 101)', () => {
    const context = build(Date.UTC(2025, 6, 15, 12, 0), { atr1h: 2 });
    expect(context.atr1h).toBe(2);
    expect(context.atr1hPct).toBeCloseTo(2 / 101, 12);
  });

  it('sin ATR (ventana corta) queda NaN en los dos campos, sin romper el contexto', () => {
    const context = build(Date.UTC(2025, 6, 15, 12, 0), { atr1h: NaN });
    expect(context.atr1h).toBeNaN();
    expect(context.atr1hPct).toBeNaN();
    expect(context.grids).toBe(4);
  });

  it('lastAtr es el último ATR de Wilder: período 3 sobre cuatro velas da 17 ÷ 9', () => {
    // Rangos verdaderos: 2, 2, 3 (la tercera cae a 9 con cierre previo 12: |9 - 12| = 3) y 1. Primer ATR (vela 3) = (2 + 2 + 3) ÷ 3 = 7/3.
    // Siguiente = (7/3 × 2 + 1) ÷ 3 = 17/9.
    const bars = [
      { high: 12, low: 10, close: 11 },
      { high: 13, low: 11, close: 12 },
      { high: 12, low: 9, close: 10 },
      { high: 11, low: 10, close: 10.5 },
    ];
    expect(lastAtr(bars, 3)).toBeCloseTo(17 / 9, 12);
    expect(lastAtr(bars.slice(0, 3), 3)).toBeCloseTo(7 / 3, 12);
  });

  it('lastAtr con menos velas que el período da NaN', () => {
    expect(lastAtr([{ high: 2, low: 1, close: 1.5 }], 14)).toBeNaN();
    expect(lastAtr([], 14)).toBeNaN();
  });
});

describe('tendencia diaria (Donchian 1d)', () => {
  it.each<DailyTrendReading>(['alcista', 'bajista', 'ninguna', 'sin_datos'])('guarda la lectura %s tal como llegó (el grid es neutral, sin a favor ni en contra)', (reading) => {
    expect(build(Date.UTC(2025, 6, 15, 12, 0), { dailyTrend: reading }).dailyTrend).toBe(reading);
  });
});

describe('el resto del contexto sale del plan y del grid cerrado', () => {
  const context = build(Date.UTC(2025, 6, 15, 12, 0), { fundingRateAtDecision: 0.0003 });

  it('rango, ancho, grillas, niveles, cantidad, nocional y apalancamiento del plan', () => {
    expect(context).toMatchObject({
      adx1h: 13.7,
      rangeWindowHours: 48,
      lowerPrice: 100,
      upperPrice: 102,
      rangeWidthPct: 0.02,
      grids: 4,
      quantityPerGrid: 0.6,
      notional: 241.8,
      leverage: 3,
    });
    expect(context.levels).toEqual([100, 100.5, 101, 101.5, 102]);
  });

  it('funding de la decisión, funding cobrado, llenados y ciclos', () => {
    expect(context.fundingRateAtDecision).toBe(0.0003);
    expect(context.fundingUsdt).toBe(-0.04);
    expect(context.fills).toBe(22);
    expect(context.cycles).toBe(11);
  });
});
