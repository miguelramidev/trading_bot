// Prueba que el motor intradía de la tendencia de 1h no mira el futuro (TB-43, parte 6, regla 5): en cada decisión T la vela de 1h en curso,
// las de 15m y 5m posteriores y el funding posterior a T no cuentan (alterarlos no cambia nada hasta T), alterar lo ya cerrado sí cambia la
// decisión (control, para que la prueba no sea vacía), el pivote del swing de la variante B es uno confirmado (se verifica contra las velas)
// y `planTrendPullback` nunca rechaza por velas o lectura de 1h que no son las cerradas en T (`invalid_candles`, `stale_hourly`).
import { describe, expect, it } from 'vitest';
import type { Candle } from '../exchange/types.js';
import {
  HOUR_MS,
  M15_MS,
  SYMBOL,
  candles5mFromLegs,
  fastTrend,
  fundingAt,
  mixedLegs,
  rawScenario,
  scenarioData,
  trendSpec,
} from '../../tests/helpers/intraday-scenarios.js';
import { assembleIntradayData, type IntradayData, type RawIntradayData } from './intraday-data.js';
import { runTrendBacktest, type TrendRunResult } from './intraday-engine.js';

const mixedRaw = rawScenario(candles5mFromLegs(mixedLegs));
const mixed = scenarioData(candles5mFromLegs(mixedLegs));
const spec = trendSpec(mixed);
const full = runTrendBacktest(mixed, spec);
const decisions = full.signals.filter((s) => s.outcome === 'taken').map((s) => s.t);

const garbage = (c: Candle): Candle => ({ ...c, open: 1, high: 1, low: 1, close: 1 });
const upTo = <T extends { t: number }>(items: readonly T[], at: number): T[] => items.filter((item) => item.t <= at);
const hourStart = (t: number): number => Math.floor(t / HOUR_MS) * HOUR_MS;

/** Los datos del escenario con series cambiadas. */
function withRaw(overrides: Partial<RawIntradayData>): IntradayData {
  return assembleIntradayData(SYMBOL, { ...mixedRaw, ...overrides });
}

function takenAt(result: TrendRunResult, t: number): boolean {
  return result.signals.some((s) => s.t === t && s.outcome === 'taken');
}

describe('runTrendBacktest: lo posterior a la decisión no cuenta', () => {
  it('el escenario tiene tres decisiones tomadas (si no, las pruebas de abajo serían vacías)', () => {
    expect(decisions).toHaveLength(3);
  });

  it.each([0, 1, 2])('decisión %i: la vela de 1h en curso, las de 15m y 5m posteriores y el funding posterior no cambian nada hasta T', (n) => {
    const T = decisions[n] ?? NaN;
    const data = withRaw({
      candles5m: mixedRaw.candles5m.map((c) => (c.openTime >= T ? garbage(c) : c)),
      candles15m: mixedRaw.candles15m.map((c) => (c.openTime >= T ? garbage(c) : c)),
      candles1h: mixedRaw.candles1h.map((c) => (c.openTime >= hourStart(T) ? garbage(c) : c)),
      funding: [...mixedRaw.funding.filter((row) => row.fundingTime <= T), fundingAt(T + 1, 0.05), fundingAt(T + HOUR_MS, -0.05)],
    });
    const result = runTrendBacktest(data, trendSpec(data));
    expect(takenAt(result, T)).toBe(true);
    expect(upTo(result.signals, T)).toEqual(upTo(full.signals, T));
    expect(upTo(result.equity, T)).toEqual(upTo(full.equity, T));
  });

  it.each([0, 1, 2])('decisión %i, control: alterar solo la vela de 1h en curso no cambia la decisión, pero la última de 1h cerrada sí', (n) => {
    const T = decisions[n] ?? NaN;
    const inProgress = withRaw({ candles1h: mixedRaw.candles1h.map((c) => (c.openTime === hourStart(T) ? garbage(c) : c)) });
    expect(takenAt(runTrendBacktest(inProgress, trendSpec(inProgress)), T)).toBe(true);
    const lastClosed = withRaw({ candles1h: mixedRaw.candles1h.map((c) => (c.openTime === hourStart(T) - HOUR_MS ? garbage(c) : c)) });
    expect(takenAt(runTrendBacktest(lastClosed, trendSpec(lastClosed)), T)).toBe(false);
  });

  it.each([0, 1, 2])('decisión %i, control: la última vela de 15m cerrada sí cambia la decisión', (n) => {
    const T = decisions[n] ?? NaN;
    const data = withRaw({ candles15m: mixedRaw.candles15m.map((c) => (c.openTime === T - M15_MS ? garbage(c) : c)) });
    expect(takenAt(runTrendBacktest(data, trendSpec(data)), T)).toBe(false);
  });

  it('el funding liquidado en T cuenta para decidir en T y el de 1 ms después no', () => {
    const T = decisions[0] ?? NaN;
    // Una tasa de 5% por cobro hace que los costos superen el tope de la ganancia esperada: la señal se rechaza si la ve.
    const atT = scenarioData(candles5mFromLegs(mixedLegs), [fundingAt(T, 0.05)]);
    const seen = runTrendBacktest(atT, trendSpec(atT));
    expect(takenAt(seen, T)).toBe(false);
    expect(seen.signals.find((s) => s.t === T)?.outcome).toBe('risk_rejected');
    const after = scenarioData(candles5mFromLegs(mixedLegs), [fundingAt(T + 1, 0.05)]);
    expect(takenAt(runTrendBacktest(after, trendSpec(after)), T)).toBe(true);
  });
});

describe('runTrendBacktest: la estrategia recibe solo lo cerrado en T', () => {
  it('ninguna evaluación se rechaza por velas que no cierran en T ni por una lectura de 1h vieja o futura', () => {
    const variants = [
      runTrendBacktest(mixed, spec),
      runTrendBacktest(mixed, trendSpec(mixed, { trend: fastTrend('swing') })),
      runTrendBacktest(mixed, { ...spec, period: { ...spec.period, from: spec.period.from + 37 * 5 * 60_000 } }), // desde un instante que no es hora en punto
    ];
    for (const result of variants) {
      expect(result.signals.length).toBeGreaterThan(0);
      const codes = result.signals.flatMap((s) => (s.code === undefined ? [] : [s.code]));
      expect(codes).not.toContain('trend:invalid_candles');
      expect(codes).not.toContain('trend:stale_hourly');
      expect(Object.keys(result.noSetups)).not.toContain('invalid_candles');
    }
  });

  it('con un hueco que cruza la ventana no se le pasan velas salteadas: se cuenta el hueco y no se rechaza por velas inválidas', () => {
    const hole = mixedRaw.candles15m.filter((c) => c.openTime !== Date.UTC(2024, 0, 5, 9, 15));
    const data = withRaw({ candles15m: hole });
    const result = runTrendBacktest(data, trendSpec(data));
    expect(result.gapSkips['15m']).toBeGreaterThan(0);
    expect(result.signals.flatMap((s) => (s.code === undefined ? [] : [s.code]))).not.toContain('trend:invalid_candles');
  });
});

describe('runTrendBacktest: variante B, el pivote es uno confirmado', () => {
  const swingData = mixed;
  const swing = runTrendBacktest(swingData, trendSpec(swingData, { trend: fastTrend('swing') }));
  const SIDE = 2; // swingSideCandles por defecto

  it('el escenario tiene al menos dos operaciones con stop en el swing', () => {
    expect(swing.trades.length).toBeGreaterThanOrEqual(2);
  });

  it.each([0, 1])('operación %i: el stop es el mínimo de una vela con dos cerradas a cada lado, y no hay un pivote más reciente', (n) => {
    const t = swing.trades[n];
    if (t === undefined) throw new Error(`el escenario de la variante B no tiene la operación ${n}`);
    const candles = swingData.candles15m;
    const last = candles.findIndex((c) => c.openTime + M15_MS === t.decidedAt);
    const ago = t.context.swingIndexAgo ?? NaN;
    // Las dos velas de su derecha ya estaban cerradas en T: la última vela cerrada es `last`.
    expect(ago).toBeGreaterThanOrEqual(SIDE);
    const low = (i: number): number => candles[i]?.low ?? NaN;
    const isPivot = (p: number): boolean => [1, 2].every((d) => low(p) < low(p - d) && low(p) < low(p + d));
    const pivot = last - ago;
    expect(isPivot(pivot)).toBe(true);
    expect(t.stopPrice).toBeCloseTo(low(pivot), 8);
    for (let later = pivot + 1; later <= last - SIDE; later += 1) expect(isPivot(later)).toBe(false);
  });
});
