// Prueba que el grid de 1h no mira el futuro (TB-44, parte 8, regla 5): lo posterior a una decisión T (velas de 5m, 15m y 1h, funding) no cambia
// nada hasta T; alterar lo ya cerrado sí cambia la decisión (control, para que la prueba no sea vacía); el plan no depende de las velas de 5m
// posteriores a la apertura; la salida fuera de rango usa solo la vela de 15m ya cerrada (no la que está en curso ni las de 5m de atrás); y con
// los datos cortados en X, los grids decididos y cerrados antes de X son idénticos campo por campo a los de la corrida completa.
import { describe, expect, it } from 'vitest';
import type { Candle } from '../exchange/types.js';
import {
  GRID_T,
  HOUR_MS,
  M5_MS,
  SYMBOL,
  anyAdxHourly,
  continued,
  cutData,
  fundingAt,
  gridFilters,
  gridHead,
  gridSpec,
  handCandles5m,
  rawScenario,
} from '../../tests/helpers/intraday-scenarios.js';
import { assembleIntradayData, type IntradayData, type RawIntradayData } from './intraday-data.js';
import { runGridHourlyBacktest, type GridHourlyRunResult } from './intraday-grid-hourly.js';

type Bar4 = readonly [number, number, number, number];

const T = GRID_T;
const H = HOUR_MS;
const MIN = 60_000;
const flat = (price: number, count: number): Bar4[] => Array.from({ length: count }, () => [price, price, price, price] as const);
const DIP: Bar4 = [101, 101, 100.4, 100.4];

/** Hora `h` con una pérdida: compra y baja bajo el piso (más abajo en cada hora); sale en la apertura de la cuarta vela y vuelve a 101. */
function losingHour(h: number): Bar4[] {
  const low = 99.6 - 0.3 * h;
  return [DIP, [100.4, 100.4, 99.9, 99.9], [99.9, 99.9, low, low], [low + 0.1, 101, low + 0.1, 101], ...flat(101, 8)];
}
const bars: Bar4[] = [...losingHour(0), ...losingHour(1), ...losingHour(2), ...flat(101, 3)];
const funding = [fundingAt(T - 3 * H, 0.0001, 100)];
const spec = { hourly: anyAdxHourly, risk: { maxDailyLossPct: undefined } };

const raw: RawIntradayData = { ...rawScenario(continued(gridHead(), handCandles5m(T, bars)), funding), filters: gridFilters };
const rawData = assembleIntradayData(SYMBOL, raw);
const run = (data: IntradayData): GridHourlyRunResult => runGridHourlyBacktest(data, gridSpec(data, spec));
const full = run(rawData);
const decisions = full.signals.filter((s) => s.outcome === 'taken').map((s) => s.t);

const garbage = (c: Candle): Candle => ({ ...c, open: 1, high: 1, low: 1, close: 1 });
const upTo = <X extends { t: number }>(items: readonly X[], at: number): X[] => items.filter((item) => item.t <= at);

function withRaw(overrides: Partial<RawIntradayData>): IntradayData {
  return assembleIntradayData(SYMBOL, { ...raw, ...overrides });
}

const takenAt = (result: GridHourlyRunResult, t: number): boolean => result.signals.some((s) => s.t === t && s.outcome === 'taken');

describe('runGridHourlyBacktest: lo posterior a la decisión no cuenta', () => {
  it('el escenario tiene tres decisiones tomadas (si no, las pruebas de abajo serían vacías)', () => {
    expect(decisions).toEqual([T, T + H, T + 2 * H]);
  });

  it.each([0, 1, 2])('decisión %i: las velas de 5m, 15m y 1h posteriores y el funding posterior no cambian nada hasta T', (n) => {
    const D = decisions[n] ?? NaN;
    const data = withRaw({
      candles5m: raw.candles5m.map((c) => (c.openTime >= D ? garbage(c) : c)),
      candles15m: raw.candles15m.map((c) => (c.openTime >= D ? garbage(c) : c)),
      candles1h: raw.candles1h.map((c) => (c.openTime >= D ? garbage(c) : c)),
      funding: [...raw.funding.filter((row) => row.fundingTime <= D), fundingAt(D + 1, 0.05), fundingAt(D + H, -0.05)],
    });
    const result = run(data);
    expect(takenAt(result, D)).toBe(true);
    expect(upTo(result.signals, D)).toEqual(upTo(full.signals, D));
    expect(upTo(result.equity, D)).toEqual(upTo(full.equity, D));
  });

  it.each([0, 1, 2])('decisión %i, control: la última vela de 1h cerrada sí cambia la decisión y la de 1h en curso no', (n) => {
    const D = decisions[n] ?? NaN;
    const inProgress = withRaw({ candles1h: raw.candles1h.map((c) => (c.openTime === D ? garbage(c) : c)) });
    expect(takenAt(run(inProgress), D)).toBe(true);
    const lastClosed = withRaw({ candles1h: raw.candles1h.map((c) => (c.openTime === D - H ? garbage(c) : c)) });
    expect(takenAt(run(lastClosed), D)).toBe(false);
  });

  it('el funding liquidado en T cuenta para decidir en T y el de 1 ms después no', () => {
    // Una tasa de 5% por cobro hace que el funding estimado supere el tope de la ganancia esperada: el rechazo `cost_to_profit` aparece si la decisión la ve.
    const seen = run(withRaw({ funding: [fundingAt(T, 0.05, 100)] }));
    expect(seen.signals.find((s) => s.t === T)).toMatchObject({ outcome: 'risk_rejected', code: 'risk:cost_to_profit' });
    const later = run(withRaw({ funding: [fundingAt(T - 3 * H, 0.0001, 100), fundingAt(T + 1, 0.05, 100)] }));
    expect(takenAt(later, T)).toBe(true);
  });

  it('el plan no depende de las velas de 5m posteriores a la apertura: niveles, rango, cantidad y lectura de 1h iguales', () => {
    const data = withRaw({
      candles5m: raw.candles5m.map((c) => (c.openTime > T ? garbage(c) : c)),
      candles15m: raw.candles15m.map((c) => (c.openTime >= T ? garbage(c) : c)),
    });
    const altered = run(data).trades[0];
    const original = full.trades[0];
    expect(altered).toBeDefined();
    expect(original).toBeDefined();
    expect(altered?.decidedAt).toBe(original?.decidedAt);
    expect(altered?.openedAt).toBe(original?.openedAt);
    expect(altered?.context).toMatchObject({
      lowerPrice: original?.context.lowerPrice,
      upperPrice: original?.context.upperPrice,
      grids: original?.context.grids,
      levels: original?.context.levels,
      quantityPerGrid: original?.context.quantityPerGrid,
      leverage: original?.context.leverage,
      adx1h: original?.context.adx1h,
    });
  });
});

describe('runGridHourlyBacktest: la salida fuera de rango usa solo la vela de 15m ya cerrada', () => {
  // El grid de la primera hora sale en la apertura de T+15m porque la vela de 15m [T, T+15m) cerró en 99,6 (bajo el piso 100).
  const exit = full.trades[0];
  const exitAt = T + 15 * MIN;

  it('el grid de control sale en T+15m por fuera de rango', () => {
    expect(exit?.exitReason).toBe('out_of_range');
    expect(exit?.closedAt).toBe(exitAt);
  });

  it('las velas de 5m y 15m de después de la apertura de salida, y la vela de 15m en curso, no cambian la salida', () => {
    const data = withRaw({
      candles5m: raw.candles5m.map((c) => (c.openTime > exitAt ? garbage(c) : c)),
      candles15m: raw.candles15m.map((c) => (c.openTime >= exitAt ? garbage(c) : c)),
    });
    const altered = run(data).trades[0];
    expect(altered?.exitReason).toBe('out_of_range');
    expect(altered?.closedAt).toBe(exit?.closedAt);
    expect(altered?.exitPrice).toBe(exit?.exitPrice);
    expect(altered?.netPnlUsdt).toBe(exit?.netPnlUsdt);
  });

  it('control: la vela de 15m que cerró en T+15m sí decide: con un cierre adentro del rango no hay salida en T+15m', () => {
    const data = withRaw({
      candles15m: raw.candles15m.map((c) => (c.openTime === T ? { ...c, close: 101, low: 100.5 } : c)),
    });
    const altered = run(data).trades[0];
    // El grid sigue abierto (todo lo demás de la hora queda en 101) hasta que la caída de la hora siguiente lo saca.
    expect(altered?.closedAt).toBeGreaterThan(exitAt + 30 * MIN);
  });
});

describe('runGridHourlyBacktest: invariancia por recorte', () => {
  it.each([
    ['con el segundo grid ya cerrado y el tercero abierto', T + 2 * H + 10 * MIN],
    ['con los tres grids cerrados', T + 2 * H + 30 * MIN],
    ['con el segundo grid abierto', T + H + 10 * MIN],
  ])('cortando los datos %s, los grids cerrados antes del corte son idénticos campo por campo', (_name, cut) => {
    const cutRun = runGridHourlyBacktest(cutData(rawData, cut), gridSpec(cutData(rawData, cut), spec));
    const before = <X extends { closedAt: number }>(items: readonly X[]): X[] => items.filter((item) => item.closedAt < cut);
    const expected = before(full.trades);
    expect(expected.length).toBeGreaterThan(0);
    expect(before(cutRun.trades)).toEqual(expected);
    expect(upTo(cutRun.signals, cut)).toEqual(upTo(full.signals, cut));
  });

  it('el corte sí importa para lo posterior: la corrida cortada no ve el tercer grid cuando se corta antes de decidirlo', () => {
    const cut = T + 2 * H - 5 * M5_MS;
    const cutRun = runGridHourlyBacktest(cutData(rawData, cut), gridSpec(cutData(rawData, cut), spec));
    expect(cutRun.trades.length).toBeLessThan(full.trades.length);
  });
});
