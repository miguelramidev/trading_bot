// Prueba el núcleo intradía del backtest (TB-44, parte 3) con una estrategia falsa, sin tocar la tendencia: salida programada (apertura de
// la vela de 5m siguiente, vela que falta, hueco de 15m, lugar ocupado), funding antes de las salidas y entradas del mismo paso, decisión
// cada hora, `skip`, entrada cancelada, fin de datos, "sin mirar el futuro" (cambiar todo lo posterior a T no cambia lo que ve `decide`) y la
// carga de datos sin la configuración de la tendencia, y los eventos con instante de los huecos con la posición abierta (`openTradeGapEvents`) y de
// las entradas que no abren (`entryDiscardEvents`: apertura cancelada, vela que falta y entrada sin vela al final del período).
import { afterEach, describe, expect, it } from 'vitest';
import { parseTrendConfig } from '../config/trend.js';
import type { Candle, FundingRateRow } from '../exchange/types.js';
import { openCandleCache, saveBatch, type CandleCache } from '../market/candle-cache.js';
import { saveFundingBatch, saveSymbolFilters } from '../market/funding-cache.js';
import type { ClosedTrade } from '../metrics/index.js';
import { testFilters } from '../../tests/helpers/backtest-scenarios.js';
import {
  HOUR_MS,
  M5_MS,
  M15_MS,
  SYMBOL,
  T0,
  aggregate,
  candles5mFromLegs,
  fastHourly,
  fundingAt,
  rawScenario,
} from '../../tests/helpers/intraday-scenarios.js';
import { runIntradayBacktest, type DecisionView, type IntradayRunSpec, type IntradayStrategy, type StrategyDecision } from './intraday-core.js';
import { assembleIntradayData, loadIntradayData, type IntradayData } from './intraday-data.js';
import type { Costs, ExitReason, FundingCharge } from './types.js';

const DAY_MS = 24 * HOUR_MS;
const dailyTrend = parseTrendConfig({ donchianPeriod: 2, historyDays: 3 });
const COSTS: Costs = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0003 };

interface FakeEntry {
  decidedAt: number;
}
interface FakePosition {
  openedAt: number;
  entryPrice: number;
  charges: FundingCharge[];
}
interface FakeClosed {
  netPnlUsdt: number;
  closedAt: number;
  openedAt: number;
  price: number;
  reason: ExitReason;
  charges: FundingCharge[];
}

interface Script {
  decisionInterval?: '15m' | '1h';
  decide: (view: DecisionView) => StrategyDecision<FakeEntry>;
  /** Si no se pasa, la estrategia no tiene `exitOnClose15m`. */
  exit?: (position: FakePosition, bar: Candle) => ExitReason | null;
  cancelWith?: string;
  initialNotes?: Record<string, number>;
  initialGapSkips?: Record<string, number>;
}

/** Lo que la estrategia falsa vio, para comprobar qué le pidió el núcleo y cuándo. */
interface Probe {
  decideT: number[];
  views: DecisionView[];
  opens: number[];
  steps: number[];
  closesAtOpen: number[];
  closesAtClose: number[];
  bars: number[];
  closed: FakeClosed[];
}

const at = <V>(list: readonly V[], index: number): V => {
  const value = list[index];
  if (value === undefined) throw new Error(`falta el elemento ${index}`);
  return value;
};

function fake(script: Script): { strategy: IntradayStrategy<FakeEntry, FakePosition, FakeClosed, ClosedTrade>; probe: Probe } {
  const probe: Probe = { decideT: [], views: [], opens: [], steps: [], closesAtOpen: [], closesAtClose: [], bars: [], closed: [] };
  const closeWith = (position: FakePosition, price: number, closedAt: number, reason: ExitReason): FakeClosed => {
    const closed = {
      netPnlUsdt: price - position.entryPrice,
      closedAt,
      openedAt: position.openedAt,
      price,
      reason,
      charges: position.charges,
    };
    probe.closed.push(closed);
    return closed;
  };
  const { exit } = script;
  const strategy: IntradayStrategy<FakeEntry, FakePosition, FakeClosed, ClosedTrade> = {
    name: 'trend',
    decisionInterval: script.decisionInterval ?? '15m',
    initialGapSkips: script.initialGapSkips ?? { '15m': 0 },
    initialNotes: script.initialNotes ?? {},
    decide(view) {
      probe.decideT.push(view.T);
      probe.views.push(view);
      return script.decide(view);
    },
    open(entry, candle) {
      probe.opens.push(candle.openTime);
      if (script.cancelWith !== undefined) return { status: 'cancelled', note: script.cancelWith };
      return { status: 'open', position: { openedAt: candle.openTime, entryPrice: candle.open, charges: [] } };
    },
    fund: (position, charge) => ({ ...position, charges: [...position.charges, charge] }),
    step(position, candle) {
      probe.steps.push(candle.openTime);
      return { position };
    },
    closeAtOpen(position, candle, reason) {
      probe.closesAtOpen.push(candle.openTime);
      return closeWith(position, candle.open, candle.openTime, reason);
    },
    closeAtClose(position, candle, reason) {
      probe.closesAtClose.push(candle.openTime);
      return closeWith(position, candle.close, candle.closeTime + 1, reason);
    },
    mark: (position, price) => (price - position.entryPrice) * 10,
    toTrade: (closed, _entry, capitalAfterUsdt) => ({
      id: `t${closed.closedAt}`,
      strategy: 'trend',
      symbol: SYMBOL,
      side: 'long',
      openedAt: closed.openedAt,
      closedAt: closed.closedAt,
      capitalAtOpen: capitalAfterUsdt - closed.netPnlUsdt,
      riskUsdt: 10,
      grossPnlUsdt: closed.netPnlUsdt,
      feesUsdt: 0,
      fundingUsdt: 0,
      netPnlUsdt: closed.netPnlUsdt,
      exitReason: closed.reason,
      taken: true,
    }),
  };
  if (exit !== undefined) {
    strategy.exitOnClose15m = (position, bar) => {
      probe.bars.push(bar.openTime);
      return exit(position, bar);
    };
  }
  return { strategy, probe };
}

/** Velas de 5m que suben 0,1 por vela desde 100 (cada apertura es distinta). */
const ramp = (count: number): Candle[] => candles5mFromLegs([{ candles: count, to: 100 + count / 10 }]);

interface BuildOptions {
  funding?: FundingRateRow[];
  /** `openTime` de las velas de 5m que faltan. */
  drop5m?: number[];
  /** `openTime` de las velas de 15m que faltan (con las de 5m presentes). */
  drop15m?: number[];
}

function build(candles5m: readonly Candle[], options: BuildOptions = {}): IntradayData {
  const kept = candles5m.filter((c) => !(options.drop5m ?? []).includes(c.openTime));
  const raw = rawScenario(kept, options.funding ?? []);
  return assembleIntradayData(
    SYMBOL,
    { ...raw, to: at(candles5m, candles5m.length - 1).openTime + M5_MS, candles15m: raw.candles15m.filter((c) => !(options.drop15m ?? []).includes(c.openTime)) },
    dailyTrend,
  );
}

const specOf = (data: IntradayData): IntradayRunSpec => ({
  period: { from: T0, to: data.to },
  hourly: fastHourly,
  costs: COSTS,
  initialCapital: 1000,
  stageDrawdownPause: 0.5,
});

/** Decide entrar en el cierre `when` y deja pasar el resto. */
const enterAt =
  (when: number) =>
  (view: DecisionView): StrategyDecision<FakeEntry> =>
    view.T === when ? { kind: 'entry', entry: { decidedAt: view.T } } : { kind: 'skip' };

describe('salida programada (exitOnClose15m)', () => {
  const candles = ramp(40);
  const exitFirstBar = (_p: FakePosition, bar: Candle): ExitReason | null => (bar.openTime === T0 + M15_MS ? 'out_of_range' : null);

  it('cierra en la apertura de la vela de 5m siguiente al cierre de 15m, con closedAt en esa apertura, antes de avanzar la posición', () => {
    const { strategy, probe } = fake({ decide: enterAt(T0 + M15_MS), exit: exitFirstBar });
    const result = runIntradayBacktest(build(candles), specOf(build(candles)), strategy);
    expect(result.trades).toHaveLength(1);
    const trade = at(result.trades, 0);
    expect(trade.openedAt).toBe(T0 + M15_MS);
    expect(trade.closedAt).toBe(T0 + 2 * M15_MS);
    expect(trade.exitReason).toBe('out_of_range');
    expect(probe.closesAtOpen).toEqual([T0 + 2 * M15_MS]);
    expect(probe.closesAtClose).toEqual([]);
    // La salida va antes que el avance: la vela de la salida no se le entrega a `step`.
    expect(probe.steps).toEqual([T0 + 3 * M5_MS, T0 + 4 * M5_MS, T0 + 5 * M5_MS]);
    // Se cierra al precio de apertura de esa vela de 5m (hecho en los datos, no calculado).
    expect(at(probe.closed, 0).price).toBe(at(candles, 6).open);
    expect(result.finalCapital).toBeCloseTo(1000 + (at(candles, 6).open - at(candles, 3).open), 9);
    expect(result.dataNotes.openTradeGaps5m).toBe(0);
  });

  it('con la vela de 5m de la salida faltante, queda pendiente hasta la próxima que exista y cuenta openTradeGaps5m una sola vez', () => {
    const data = build(candles, { drop5m: [T0 + 6 * M5_MS] });
    const { strategy, probe } = fake({ decide: enterAt(T0 + M15_MS), exit: exitFirstBar });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(result.trades).toHaveLength(1);
    expect(at(result.trades, 0).closedAt).toBe(T0 + 7 * M5_MS);
    expect(at(probe.closed, 0).price).toBe(at(candles, 7).open);
    expect(result.dataNotes.openTradeGaps5m).toBe(1);
  });

  it('si falta la vela de 15m real, no evalúa la salida y suma openTradeGaps15m (declarada en initialNotes)', () => {
    const data = build(candles, { drop15m: [T0 + M15_MS] });
    const { strategy, probe } = fake({
      decide: enterAt(T0 + M15_MS),
      exit: (_p, bar) => (bar.openTime >= T0 + 2 * M15_MS ? 'out_of_range' : null),
      initialNotes: { openTradeGaps15m: 0 },
    });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(result.dataNotes.openTradeGaps15m).toBe(1);
    // La vela que falta nunca se le pasó a la estrategia; la siguiente sí, y la salida sale un cierre más tarde.
    expect(probe.bars).toEqual([T0 + 2 * M15_MS]);
    expect(at(result.trades, 0).closedAt).toBe(T0 + 3 * M15_MS);
  });

  it('con la vela de 15m en su lugar, openTradeGaps15m queda en 0', () => {
    const { strategy } = fake({ decide: enterAt(T0 + M15_MS), exit: exitFirstBar, initialNotes: { openTradeGaps15m: 0 } });
    const result = runIntradayBacktest(build(candles), specOf(build(candles)), strategy);
    expect(result.dataNotes.openTradeGaps15m).toBe(0);
  });

  it('una estrategia sin exitOnClose15m no mira las velas de 15m ni cuenta openTradeGaps15m', () => {
    const data = build(candles, { drop15m: [T0 + M15_MS] });
    const { strategy, probe } = fake({ decide: enterAt(T0 + M15_MS) });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(result.dataNotes).not.toHaveProperty('openTradeGaps15m');
    expect(probe.bars).toEqual([]);
    expect(at(result.trades, 0).exitReason).toBe('end_of_data');
  });

  it.each<[string, StrategyDecision<FakeEntry>]>([
    ['una entrada nueva', { kind: 'entry', entry: { decidedAt: T0 + 2 * M15_MS } }],
    ['un rechazo de la estrategia', { kind: 'rejected', outcome: 'strategy_rejected', code: 'grid:other' }],
    ['un rechazo de riesgo', { kind: 'rejected', outcome: 'risk_rejected', code: 'risk:daily_loss' }],
  ])('con una salida programada el lugar está ocupado: %s cuenta risk:max_open_bots y no abre nada', (_name, decision) => {
    const { strategy, probe } = fake({
      decide: (view) => {
        if (view.T === T0 + M15_MS) return { kind: 'entry', entry: { decidedAt: view.T } };
        return view.T === T0 + 2 * M15_MS ? decision : { kind: 'skip' };
      },
      exit: exitFirstBar,
    });
    const data = build(candles);
    const result = runIntradayBacktest(data, specOf(data), strategy);
    const rejected = result.signals.find((s) => s.t === T0 + 2 * M15_MS);
    expect(rejected).toEqual({ t: T0 + 2 * M15_MS, strategy: 'trend', symbol: SYMBOL, outcome: 'risk_rejected', code: 'risk:max_open_bots' });
    expect(at(probe.views, 1).occupied).toBe(true);
    expect(at(probe.views, 1).riskState.openBots).toBe(1);
    expect(probe.opens).toEqual([T0 + M15_MS]);
    expect(result.trades).toHaveLength(1);
  });

  it('con el lugar libre, una entrada queda programada y un rechazo se cuenta con su propio código', () => {
    const { strategy, probe } = fake({
      decide: (view) => {
        if (view.T === T0 + M15_MS) return { kind: 'rejected', outcome: 'risk_rejected', code: 'risk:daily_loss' };
        if (view.T === T0 + 2 * M15_MS) return { kind: 'rejected', outcome: 'strategy_rejected', code: 'trend:no_room' };
        return view.T === T0 + 3 * M15_MS ? { kind: 'entry', entry: { decidedAt: view.T } } : { kind: 'skip' };
      },
    });
    const data = build(candles);
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(result.signals).toEqual([
      { t: T0 + M15_MS, strategy: 'trend', symbol: SYMBOL, outcome: 'risk_rejected', code: 'risk:daily_loss' },
      { t: T0 + 2 * M15_MS, strategy: 'trend', symbol: SYMBOL, outcome: 'strategy_rejected', code: 'trend:no_room' },
      { t: T0 + 3 * M15_MS, strategy: 'trend', symbol: SYMBOL, outcome: 'taken' },
    ]);
    expect(probe.opens).toEqual([T0 + 3 * M15_MS]);
  });

  it('el capital que ve la estrategia después de una operación es el realizado (cuenta compuesta)', () => {
    const { strategy, probe } = fake({ decide: enterAt(T0 + M15_MS), exit: exitFirstBar });
    const data = build(candles);
    runIntradayBacktest(data, specOf(data), strategy);
    const capitals = probe.views.map((v) => v.capital);
    expect(at(capitals, 0)).toBe(1000);
    expect(at(capitals, 2)).toBeCloseTo(1000 + (at(candles, 6).open - at(candles, 3).open), 9);
  });
});

describe('funding', () => {
  const candles = ramp(108); // 9 h: cruza las 08:00 UTC
  const EIGHT = T0 + 8 * HOUR_MS;

  it('una salida en la apertura de las 08:00 paga la fila de las 08:00', () => {
    const data = build(candles, { funding: [fundingAt(EIGHT, 0.0003, 105)] });
    const { strategy, probe } = fake({
      decide: enterAt(T0 + 7 * HOUR_MS),
      exit: (_p, bar) => (bar.openTime === EIGHT - M15_MS ? 'out_of_range' : null),
    });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(at(result.trades, 0).closedAt).toBe(EIGHT);
    expect(at(probe.closed, 0).charges).toEqual([{ rate: 0.0003, markPrice: 105 }]);
  });

  it('una entrada en la apertura de las 08:00 no paga la fila de las 08:00', () => {
    const data = build(candles, { funding: [fundingAt(EIGHT, 0.0003, 105)] });
    const { strategy, probe } = fake({ decide: enterAt(EIGHT) });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(probe.opens).toEqual([EIGHT]);
    expect(at(result.trades, 0).exitReason).toBe('end_of_data');
    expect(at(probe.closed, 0).charges).toEqual([]);
  });

  it('una posición que cruza las 08:00 paga la fila una sola vez, y sin precio de marca usa la apertura de la vela de esa franja', () => {
    const data = build(candles, { funding: [fundingAt(EIGHT, 0.0002, null)] });
    const { strategy, probe } = fake({ decide: enterAt(T0 + HOUR_MS) });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    const [charge, ...rest] = at(probe.closed, 0).charges;
    expect(rest).toEqual([]);
    expect(charge).toEqual({ rate: 0.0002, markPrice: at(candles, 96).open });
    expect(result.dataNotes.fundingMarkFallbacks).toBe(1);
  });

  it('el funding no se cobra si no hay posición abierta', () => {
    const data = build(candles, { funding: [fundingAt(EIGHT, 0.0003, 105)] });
    const { strategy, probe } = fake({ decide: () => ({ kind: 'skip' }) });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(result.trades).toEqual([]);
    expect(probe.closed).toEqual([]);
    expect(result.dataNotes.fundingMarkFallbacks).toBe(0);
  });

  it('la tasa que ve la decisión es la última liquidada hasta T (incluida la de T), y 0 si no hay ninguna', () => {
    const rows = [fundingAt(T0 + 8 * HOUR_MS, 0.0002), fundingAt(T0 + 16 * HOUR_MS, 0.0003)];
    const data = build(ramp(200), { funding: rows });
    const { strategy, probe } = fake({ decide: () => ({ kind: 'skip' }) });
    runIntradayBacktest(data, specOf(data), strategy);
    const rateAt = (t: number): number => {
      const index = probe.decideT.indexOf(t);
      return at(probe.views, index).fundingRate;
    };
    expect(rateAt(T0 + M15_MS)).toBe(0);
    expect(rateAt(EIGHT - M15_MS)).toBe(0);
    expect(rateAt(EIGHT)).toBe(0.0002);
    expect(rateAt(EIGHT + M15_MS)).toBe(0.0002);
  });
});

describe('decisionInterval 1h', () => {
  const candles = ramp(48); // 4 h

  it('decide solo en los cierres de 1h, y cuenta gap y none aunque el lugar esté ocupado', () => {
    const { strategy, probe } = fake({
      decisionInterval: '1h',
      initialGapSkips: { '1h': 0 },
      decide: (view) => {
        if (view.T === T0 + HOUR_MS) return { kind: 'entry', entry: { decidedAt: view.T } };
        if (view.T === T0 + 2 * HOUR_MS) return { kind: 'gap', series: '1h' };
        if (view.T === T0 + 3 * HOUR_MS) return { kind: 'none', code: 'no_setup' };
        return { kind: 'skip' };
      },
    });
    const data = build(candles);
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(probe.decideT).toEqual([T0 + HOUR_MS, T0 + 2 * HOUR_MS, T0 + 3 * HOUR_MS, T0 + 4 * HOUR_MS]);
    expect(at(probe.views, 2).occupied).toBe(true);
    expect(result.gapSkips).toEqual({ '1h': 1 });
    expect(result.noSetups).toEqual({ no_setup: 1 });
    expect(result.signals).toEqual([
      { t: T0 + HOUR_MS, strategy: 'trend', symbol: SYMBOL, outcome: 'taken' },
      { t: T0 + 2 * HOUR_MS, strategy: 'trend', symbol: SYMBOL, outcome: 'skipped_gap' },
    ]);
    // El patrimonio igual se anota en cada cierre de 15m.
    expect(result.equity).toHaveLength(16);
  });
});

describe('resultado de una corrida', () => {
  it('skip no deja rastro en signals, noSetups ni gapSkips, y el resto queda en sus valores iniciales', () => {
    const data = build(ramp(24)); // 2 h
    const { strategy } = fake({ decide: () => ({ kind: 'skip' }), initialNotes: { custom: 0 } });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(result.signals).toEqual([]);
    expect(result.noSetups).toEqual({});
    expect(result.gapSkips).toEqual({ '15m': 0 });
    expect(result.trades).toEqual([]);
    expect(result.finalCapital).toBe(1000);
    expect(result.stageDrawdownWouldPauseAt).toBeNull();
    expect(result.dataNotes).toEqual({
      entriesDropped: 0,
      custom: 0,
      openTradeGaps5m: 0,
      fundingMarkFallbacks: 0,
      fundingMarkFromLastCandle: 0,
      fundingSkippedNoPrice: 0,
    });
    expect(result.equity.map((p) => p.t)).toEqual(Array.from({ length: 8 }, (_, i) => T0 + (i + 1) * M15_MS));
    expect(result.equity.every((p) => p.equityUsdt === 1000)).toBe(true);
  });

  it('el patrimonio suma el resultado no realizado al cierre de la última vela de 5m', () => {
    const candles = ramp(24);
    const data = build(candles);
    const { strategy } = fake({ decide: enterAt(T0 + M15_MS) });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    // Cierre de 15m en T0+30m: última vela de 5m procesada = la 5, posición abierta en la apertura de la 3 (mark = delta × 10).
    const point = result.equity.find((p) => p.t === T0 + 2 * M15_MS);
    expect(point?.equityUsdt).toBeCloseTo(1000 + (at(candles, 5).close - at(candles, 3).open) * 10, 9);
    expect(result.equity.find((p) => p.t === T0 + M15_MS)?.equityUsdt).toBe(1000);
  });

  it('una entrada cancelada por la estrategia suma su nota a dataNotes y no deja operación', () => {
    const data = build(ramp(24));
    const { strategy, probe } = fake({ decide: enterAt(T0 + M15_MS), cancelWith: 'entryCancelled', initialNotes: { entryCancelled: 0 } });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(probe.opens).toEqual([T0 + M15_MS]);
    expect(result.dataNotes.entryCancelled).toBe(1);
    expect(result.trades).toEqual([]);
    expect(result.finalCapital).toBe(1000);
  });

  it('al terminar los datos cierra lo abierto al cierre de la última vela de 5m con end_of_data', () => {
    const candles = ramp(24);
    const data = build(candles);
    const { strategy, probe } = fake({ decide: enterAt(T0 + M15_MS) });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    const trade = at(result.trades, 0);
    expect(trade.exitReason).toBe('end_of_data');
    expect(trade.closedAt).toBe(data.to);
    expect(probe.closesAtClose).toEqual([T0 + 23 * M5_MS]);
    expect(at(probe.closed, 0).price).toBe(at(candles, 23).close);
    expect(result.finalCapital).toBeCloseTo(1000 + (at(candles, 23).close - at(candles, 3).open), 9);
  });

  it('una entrada decidida en el último cierre no tiene vela donde abrir: se descarta y suma entriesDropped', () => {
    const data = build(ramp(24));
    const { strategy, probe } = fake({ decide: enterAt(data.to) });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(result.dataNotes.entriesDropped).toBe(1);
    expect(probe.opens).toEqual([]);
    expect(result.trades).toEqual([]);
  });

  it('una entrada cuya vela de 5m falta se descarta y suma entriesDropped', () => {
    const data = build(ramp(24), { drop5m: [T0 + M15_MS] });
    const { strategy, probe } = fake({ decide: enterAt(T0 + M15_MS) });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(result.dataNotes.entriesDropped).toBe(1);
    expect(probe.opens).toEqual([]);
    expect(result.trades).toEqual([]);
  });
});

describe('sin mirar el futuro', () => {
  const legs = [
    { candles: 480, to: 130 },
    { candles: 480, to: 105 },
    { candles: 480, to: 140 },
  ];
  const original = candles5mFromLegs(legs); // 5 días
  const K = T0 + 3 * DAY_MS + 6 * HOUR_MS;
  const rows = [-8, 0, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80, 88, 96, 104, 112].map((h, i) => fundingAt(T0 + h * HOUR_MS, 0.0001 * (i + 1), 100 + i));

  const shifted = original.map((c, i) =>
    c.openTime >= K
      ? { ...c, open: c.open * 2.5 + (i % 7), high: c.high * 2.5 + (i % 7), low: c.low * 2.5 + (i % 7), close: c.close * 2.5 + (i % 7) }
      : c,
  );
  const futureRows = rows.map((row) => (row.fundingTime > K ? { ...row, fundingRate: row.fundingRate * 10 + 0.01, markPrice: 7 } : row));

  /** Todo lo que `decide` ve de T, guardado como texto. */
  function observe(candles: readonly Candle[], funding: FundingRateRow[]): { T: number; seen: string }[] {
    const log: { T: number; seen: string }[] = [];
    const data = build(candles, { funding });
    const { strategy } = fake({
      decide: (view) => {
        const last = (series: readonly Candle[], index: number): unknown[] => series.slice(Math.max(0, index - 2), index + 1).map((c) => [c.openTime, c.open, c.high, c.low, c.close]);
        log.push({
          T: view.T,
          seen: JSON.stringify({
            i15: view.index15m,
            i1h: view.index1h,
            c15: last(view.data.candles15m, view.index15m),
            c1h: last(view.data.candles1h, view.index1h),
            hourly: view.hourly(),
            daily: view.dailyTrend(),
            rate: view.fundingRate,
            capital: view.capital,
            occupied: view.occupied,
          }),
        });
        return { kind: 'skip' };
      },
    });
    runIntradayBacktest(data, specOf(data), strategy);
    return log;
  }

  it('cambiar todo lo posterior a T no cambia lo que ve decide(view) en T', () => {
    const before = observe(original, rows);
    const after = observe(shifted, futureRows);
    const upToK = (log: { T: number; seen: string }[]) => log.filter((entry) => entry.T <= K);
    expect(upToK(before).length).toBeGreaterThan(300);
    expect(upToK(after)).toEqual(upToK(before));
    // Control: después de K los datos sí cambiaron, así que el test podría detectar una fuga.
    expect(after.filter((entry) => entry.T > K)).not.toEqual(before.filter((entry) => entry.T > K));
  });

  it('los índices apuntan a la última vela cerrada hasta T y nunca a una que cierra después', () => {
    const data = build(original, { funding: rows });
    const { strategy, probe } = fake({ decide: () => ({ kind: 'skip' }), decisionInterval: '15m' });
    runIntradayBacktest(data, specOf(data), strategy);
    expect(probe.views.length).toBeGreaterThan(300);
    for (const view of probe.views) {
      const c15 = at(data.candles15m, view.index15m);
      expect(c15.openTime + M15_MS).toBe(view.T);
      if (view.index1h < 0) {
        expect(view.T).toBeLessThan(T0 + HOUR_MS);
        continue;
      }
      const c1h = at(data.candles1h, view.index1h);
      expect(c1h.openTime + HOUR_MS).toBeLessThanOrEqual(view.T);
      expect((data.candles1h[view.index1h + 1]?.openTime ?? Infinity) + HOUR_MS).toBeGreaterThan(view.T);
    }
  });
});

describe('loadIntradayData sin la configuración de la tendencia', () => {
  let cache: CandleCache | undefined;
  afterEach(() => {
    cache?.close();
    cache = undefined;
  });

  it('carga la serie de 15m desde `from` (no trae historia de 15m) y las de 1h y 1d con su historia', () => {
    const candles5m = candles5mFromLegs([{ candles: 8 * 288, to: 130 }]);
    const open = openCandleCache(':memory:');
    cache = open;
    saveBatch(open, { candles: [...candles5m, ...aggregate(candles5m, '15m'), ...aggregate(candles5m, '1h'), ...aggregate(candles5m, '1d')], gaps: [] });
    saveFundingBatch(open, SYMBOL, [fundingAt(T0), fundingAt(T0 + 8 * HOUR_MS)], { from: T0, to: T0 + 8 * DAY_MS });
    saveSymbolFilters(open, testFilters(SYMBOL), 1_700_000_000_000);
    const from = T0 + 5 * DAY_MS;
    const data = loadIntradayData(open, { symbol: SYMBOL, from, to: from + DAY_MS }, { hourly: fastHourly, dailyTrend });
    expect(data.candles15m[0]?.openTime).toBe(from);
    expect(data.candles5m[0]?.openTime).toBe(from);
    expect(data.candles1h[0]?.openTime).toBe(from - 80 * HOUR_MS);
    expect(data.candles1d[0]?.openTime).toBe(from - 3 * DAY_MS);
    expect(data.to).toBe(from + DAY_MS);
  });
});

describe('eventos con instante de los huecos y de las entradas que no abren', () => {
  const candles = ramp(40);

  it('una entrada cancelada por la estrategia deja un evento con el código del informe y el instante de la apertura; la señal sigue taken', () => {
    const data = build(candles);
    const { strategy } = fake({ decide: enterAt(T0 + M15_MS), cancelWith: 'openOutOfRange', initialNotes: { openOutOfRange: 0 } });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(result.entryDiscardEvents).toEqual([{ t: T0 + M15_MS, code: 'open_out_of_range' }]);
    expect(result.dataNotes.openOutOfRange).toBe(1);
    expect(result.signals).toEqual([{ t: T0 + M15_MS, strategy: 'trend', symbol: SYMBOL, outcome: 'taken' }]);
  });

  it('el código se arma desde la clave de la nota: entryCancelledGap es entry_cancelled_gap', () => {
    const data = build(candles);
    const { strategy } = fake({ decide: enterAt(T0 + M15_MS), cancelWith: 'entryCancelledGap', initialNotes: { entryCancelledGap: 0 } });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(result.entryDiscardEvents).toEqual([{ t: T0 + M15_MS, code: 'entry_cancelled_gap' }]);
  });

  it('una entrada cuya vela de 5m falta deja entries_dropped con el instante de la apertura que faltó', () => {
    const data = build(candles, { drop5m: [T0 + M15_MS] });
    const { strategy } = fake({ decide: enterAt(T0 + M15_MS) });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(result.entryDiscardEvents).toEqual([{ t: T0 + M15_MS, code: 'entries_dropped' }]);
    expect(result.dataNotes.entriesDropped).toBe(1);
  });

  it('una entrada decidida en el último cierre (sin vela al final del período) deja entries_dropped con t = period.to', () => {
    const data = build(ramp(24));
    const spec = specOf(data);
    const { strategy } = fake({ decide: enterAt(data.to) });
    const result = runIntradayBacktest(data, spec, strategy);
    expect(result.entryDiscardEvents).toEqual([{ t: data.to, code: 'entries_dropped' }]);
    expect(data.to).toBe(spec.period.to);
    expect(result.dataNotes.entriesDropped).toBe(1);
  });

  it('un hueco de 5m con la posición abierta deja open_trade_gaps_5m en el instante de la vela que faltó, una vez por hueco', () => {
    const data = build(candles, { drop5m: [T0 + 6 * M5_MS, T0 + 8 * M5_MS] });
    const { strategy } = fake({ decide: enterAt(T0 + M15_MS) });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(result.openTradeGapEvents).toEqual([
      { t: T0 + 6 * M5_MS, code: 'open_trade_gaps_5m' },
      { t: T0 + 8 * M5_MS, code: 'open_trade_gaps_5m' },
    ]);
    expect(result.dataNotes.openTradeGaps5m).toBe(2);
  });

  it('un hueco de 15m con la posición abierta deja open_trade_gaps_15m en el cierre de la vela que faltó', () => {
    const data = build(candles, { drop15m: [T0 + M15_MS] });
    const { strategy } = fake({ decide: enterAt(T0 + M15_MS), exit: () => null, initialNotes: { openTradeGaps15m: 0 } });
    const result = runIntradayBacktest(data, specOf(data), strategy);
    expect(result.openTradeGapEvents).toEqual([{ t: T0 + 2 * M15_MS, code: 'open_trade_gaps_15m' }]);
    expect(result.dataNotes.openTradeGaps15m).toBe(1);
  });

  it('un hueco sin posición abierta no deja eventos, y una corrida sin problemas tampoco', () => {
    const gap = build(candles, { drop5m: [T0 + 6 * M5_MS] });
    expect(runIntradayBacktest(gap, specOf(gap), fake({ decide: () => ({ kind: 'skip' }) }).strategy).openTradeGapEvents).toEqual([]);
    const clean = build(candles);
    const result = runIntradayBacktest(clean, specOf(clean), fake({ decide: enterAt(T0 + M15_MS) }).strategy);
    expect(result.openTradeGapEvents).toEqual([]);
    expect(result.entryDiscardEvents).toEqual([]);
  });
});
