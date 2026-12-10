// Prueba el breakout de tendencia en el motor del backtest (TB-34) con velas armadas a mano: la orden límite que se llena en la primera
// vela, vence, se cancela porque la vela abre en el stop o queda pendiente al final; el stop cuenta en la vela del llenado y el TP no;
// una pendiente bloquea otra señal; el funding con la posición abierta; el cierre `end_of_data`; la variante diaria y sus huecos.
// Las cifras del plan (entrada, stop, cantidad) salen de `planBreakout` con las mismas velas: así las velas de después se arman
// relativas a ellas y el test no depende de redondeos a mano.
import { describe, expect, it } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { parseBreakoutConfig, type BreakoutConfig } from '../config/breakout.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import type { FundingRateRow } from '../exchange/types.js';
import { planBreakout, type BreakoutPlan } from '../strategies/breakout/index.js';
import {
  HOUR_MS,
  T0,
  aggregate4h,
  cycleBars,
  dailyCandles,
  fastRegimeConfig,
  rawFrom1h,
  symbolDataFrom1h,
  testFilters,
  type Bar,
} from '../../tests/helpers/backtest-scenarios.js';
import { assembleSymbolData } from './data.js';
import { runBacktest, type RunResult, type RunSpec } from './engine.js';

const SYMBOL = 'SOLUSDT';
const DAY_MS = 24 * HOUR_MS;
const COSTS = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 };
const H = (hours: number): number => T0 + hours * HOUR_MS;

/** Canal de 10 velas y calentamiento de 20: bastan 21 velas de 4h (84 h) en vez de 101. */
const CONFIG_4H = parseBreakoutConfig({ timeframe: '4h', channelCandles: 10, atrWarmupCandles: 20 });

function bar(hour: number, open: number, high: number, low: number, close: number): Bar {
  return { openTime: H(hour), open, high, low, close };
}

/** Velas de 1h planas en 100 (mecha de ±0,5) para las horas `[from, to)`. */
function flat(from: number, to: number): Bar[] {
  return Array.from({ length: to - from }, (_, i) => bar(from + i, 100, 100.5, 99.5, 100));
}

/** Horas 0 a 87 planas y el bloque de 4h de las horas 88 a 91 que cierra en 103 por encima del canal (máximo 100,5): la señal sale en H(92). */
const PREFIX: Bar[] = [
  ...flat(0, 88),
  bar(88, 100, 101, 99.9, 101),
  bar(89, 101, 102, 100.9, 102),
  bar(90, 102, 103, 101.9, 103),
  bar(91, 103, 103.2, 102.9, 103),
];
const SIGNAL_AT = H(92);

/** El plan que arma `planBreakout` con las velas del prefijo (las mismas que ve `advise` en el motor). */
function planOfPrefix(): BreakoutPlan {
  const result = planBreakout(
    { timeframe: '4h', candles: aggregate4h(PREFIX), dailyTrend: 'alcista', decidedAt: SIGNAL_AT, capital: 20, filters: testFilters(SYMBOL) },
    CONFIG_4H,
    defaultRiskConfig,
  );
  if (result.status !== 'plan') throw new Error(`se esperaba un plan y salió ${result.status}`);
  return result.plan;
}
const PLAN = planOfPrefix();
const ENTRY = PLAN.entry.price;

function specFor(bars: readonly Bar[], over: Partial<RunSpec> = {}): RunSpec {
  const first = bars[0];
  const last = bars[bars.length - 1];
  if (first === undefined || last === undefined) throw new Error('sin velas');
  return {
    period: { from: first.openTime, to: last.openTime + HOUR_MS },
    strategies: ['breakout'],
    symbols: [SYMBOL],
    configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig, breakout: CONFIG_4H },
    costs: COSTS,
    capitalMode: 'fixed',
    account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
    ...over,
  };
}

/** Corre el breakout con el prefijo y `after` (las velas desde la apertura que sigue a la señal, la hora 92). */
function runAfter(after: readonly Bar[], funding: readonly FundingRateRow[] = [], over: Partial<RunSpec> = {}): RunResult {
  const bars = [...PREFIX, ...after];
  return runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars, funding) }, specFor(bars, over));
}

function onlyTrade(result: RunResult): RunResult['trades'][number] {
  expect(result.trades).toHaveLength(1);
  const trade = result.trades[0];
  if (trade === undefined) throw new Error('sin operaciones');
  return trade;
}

function row(hours: number, rate: number): FundingRateRow {
  return { symbol: SYMBOL, fundingTime: H(hours), fundingRate: rate, markPrice: 103 };
}

/** Velas de la hora `from` a la `to` (exclusive) que no tocan la entrada, el stop ni el TP: abren, cierran y no bajan de 103,5. */
function above(from: number, to: number): Bar[] {
  return Array.from({ length: to - from }, (_, i) => bar(from + i, 104, 105, 103.5, 104));
}

/** Como `above`, pero el cierre (103,1) queda debajo del máximo del canal (103,2): el 4h que cierra no es una ruptura nueva. */
function quiet(from: number, to: number): Bar[] {
  return Array.from({ length: to - from }, (_, i) => bar(from + i, 104, 105, 103.05, 103.1));
}

describe('el plan del escenario', () => {
  it('es un largo con la entrada en 103, el stop abajo y el TP arriba, y vale 4 horas', () => {
    expect(PLAN.side).toBe('long');
    expect(ENTRY).toBe(103);
    expect(PLAN.stopPrice).toBeLessThan(ENTRY);
    expect(PLAN.takeProfitPrice).toBeGreaterThan(ENTRY);
    expect(PLAN.entry.validUntil).toBe(H(96));
  });
});

describe('orden que se llena en la primera vela y toma el TP', () => {
  // h92: baja a 102,9 (< 103): se llena a 103 como maker y el TP no cuenta; h93: pico a 108 (> TP): toma el TP.
  const result = runAfter([bar(92, 103.5, 103.8, 102.9, 103.2), bar(93, 103.2, PLAN.takeProfitPrice + 1, 103, 103)]);

  it('registra la señal en el cierre de la vela de 4h y la operación como breakout', () => {
    expect(result.signals).toEqual([{ t: SIGNAL_AT, strategy: 'breakout', symbol: SYMBOL, outcome: 'taken' }]);
    const trade = onlyTrade(result);
    expect(trade.strategy).toBe('breakout');
    expect(trade.id).toBe(`${SYMBOL}-breakout-${H(92)}`);
    expect(trade.side).toBe('long');
    expect(trade.openedAt).toBe(H(92));
    expect(trade.capitalAtOpen).toBe(20);
    expect(trade.taken).toBe(true);
    expect(trade.filledOrders).toBe(1);
    expect(trade.totalOrders).toBe(1);
    expect(trade.cycles).toBe(0);
    expect(trade).not.toHaveProperty('rMultiple');
  });

  it('cierra por take profit en la vela siguiente a la del llenado, con la cantidad y el 1R de la señal', () => {
    const trade = onlyTrade(result);
    expect(trade.exitReason).toBe('take_profit');
    expect(trade.exitPrice).toBe(PLAN.takeProfitPrice);
    expect(trade.closedAt).toBe(H(94));
    expect(trade.riskUsdt).toBe(PLAN.riskUsdt);
    expect(trade.grossPnlUsdt).toBeCloseTo((PLAN.takeProfitPrice - ENTRY) * PLAN.quantity, 10);
    // entrada maker + TP maker
    expect(trade.feesUsdt).toBeCloseTo(PLAN.quantity * (ENTRY + PLAN.takeProfitPrice) * COSTS.makerFeeRate, 10);
    expect(trade.netPnlUsdt).toBeCloseTo(trade.grossPnlUsdt - trade.feesUsdt, 10);
    expect(result.finalCapital).toBeCloseTo(20 + trade.netPnlUsdt, 9);
  });

  it('cuenta una orden puesta y llena, y termina en end_of_data', () => {
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 1, expired: 0, cancelledGap: 0 });
    expect(result.endReason).toBe('end_of_data');
    expect(result.planStats).toEqual({ gridsHistogram: {}, gridsAtMin: 0, dcaOrderCountHistogram: {}, dcaAtMin: 0 });
  });
});

describe('orden que vence', () => {
  // La vela 92 a 99 abre en 104 y no baja de 103,5: la límite (103) nunca se atraviesa. Vale hasta H(96).
  const bars = quiet(92, 100);
  const result = runAfter(bars);

  it('vence en la primera vela que abre en validUntil: no hay operación y se cuenta vencida', () => {
    expect(result.trades).toEqual([]);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 0, expired: 1, cancelledGap: 0 });
    expect(result.signals).toEqual([{ t: SIGNAL_AT, strategy: 'breakout', symbol: SYMBOL, outcome: 'taken' }]);
  });

  it('con entryValidityCandles 2 la misma orden sigue pendiente a las 96 h y se llena en esa vela', () => {
    const configs = { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig, breakout: { ...CONFIG_4H, entryValidityCandles: 2 } };
    const longer = runAfter([...above(92, 96), bar(96, 104, 104.2, 102.9, 103.5), bar(97, 103.5, 103.6, 103.2, 103.5)], [], { configs });
    expect(longer.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 1, expired: 0, cancelledGap: 0 });
    expect(onlyTrade(longer).openedAt).toBe(H(96));
  });
});

describe('una pendiente bloquea otra señal', () => {
  const bars = above(92, 100);

  it('mientras la orden vale bloquea: con entryValidityCandles 2 el cierre de las 96 h (otra ruptura con plan) no da señal nueva', () => {
    const configs = { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig, breakout: { ...CONFIG_4H, entryValidityCandles: 2 } };
    const candles = aggregate4h([...PREFIX, ...bars.slice(0, 4)]);
    const again = planBreakout(
      { timeframe: '4h', candles, dailyTrend: 'alcista', decidedAt: H(96), capital: 20, filters: testFilters(SYMBOL) },
      { ...CONFIG_4H, entryValidityCandles: 2 },
      defaultRiskConfig,
    );
    expect(again.status).toBe('plan');
    const result = runAfter(quiet(92, 100), [], { configs });
    expect(result.signals.filter((s) => s.outcome === 'taken')).toHaveLength(1);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 0, expired: 1, cancelledGap: 0 });
  });

  it('la orden vencida ya no ocupa el lugar en el cierre en que vence: a las 96 h se decide y sale otra señal', () => {
    const result = runAfter(bars);
    const taken = result.signals.filter((s) => s.outcome === 'taken').map((s) => s.t);
    expect(taken).toEqual([SIGNAL_AT, H(96)]);
    const counts = result.dataNotes.breakoutOrders;
    expect(counts).toEqual({ placed: 2, filled: 1, expired: 1, cancelledGap: 0 });
  });

  it('rupturas seguidas que nunca se llenan: una orden por cada cierre con plan, no una de cada dos', () => {
    // Escalones de 4h que abren por encima del cierre anterior (la límite, el cierre anterior, nunca se toca) y cierran por encima
    // del máximo del canal: hay plan en cada cierre de 4h.
    const steps: Bar[] = [];
    for (let block = 0; block < 7; block += 1) {
      const base = 104 + block * 2;
      for (let h = 0; h < 4; h += 1) steps.push(bar(92 + block * 4 + h, base, base + 0.5, base - 0.1, base + 0.3));
    }
    const result = runAfter(steps);
    const taken = result.signals.filter((s) => s.outcome === 'taken').map((s) => s.t);
    // la señal de las 120 h (fin del período) queda programada y se descarta: nunca se pone
    expect(taken).toEqual([92, 96, 100, 104, 108, 112, 116, 120].map(H));
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 7, filled: 0, expired: 7, cancelledGap: 0 });
  });

  it('la pendiente cuenta como bot abierto para risk/: otro par con ruptura se rechaza por max_open_bots mientras dura', () => {
    // Dos pares con la misma señal. A las 92 h el primero deja la entrada programada y el segundo ya choca con el límite de bots
    // abiertos; a las 96 h la del primero vence y se decide de nuevo: el primero toma otra señal y el segundo vuelve a chocar.
    const bars2 = [...PREFIX, ...above(92, 96)];
    const data = {
      [SYMBOL]: symbolDataFrom1h(SYMBOL, bars2),
      ETHUSDT: symbolDataFrom1h('ETHUSDT', bars2),
    };
    const result = runBacktest(data, { ...specFor(bars2), symbols: [SYMBOL, 'ETHUSDT'] });
    const outcomes = result.signals.map((s) => `${String(s.t)}:${s.symbol}:${s.outcome}${'code' in s ? `:${String(s.code)}` : ''}`);
    expect(outcomes).toEqual([
      `${SIGNAL_AT}:${SYMBOL}:taken`,
      `${SIGNAL_AT}:ETHUSDT:risk_rejected:risk:max_open_bots`,
      `${H(96)}:${SYMBOL}:taken`,
      `${H(96)}:ETHUSDT:risk_rejected:risk:max_open_bots`,
    ]);
    expect(result.dataNotes.breakoutOrders?.placed).toBe(1);
  });
});

describe('orden cancelada porque la vela abre en el stop o más allá', () => {
  it('pendiente: la vela siguiente abre por debajo del stop; se cuenta cancelada y libera el par', () => {
    const through = PLAN.stopPrice - 0.5;
    const result = runAfter([bar(92, 104, 105, 103.5, 104), bar(93, through, through + 0.5, through - 0.3, through), ...flat(94, 100).map((b) => ({ ...b, open: through, high: through + 0.3, low: through - 0.3, close: through }))]);
    expect(result.trades).toEqual([]);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 0, expired: 0, cancelledGap: 1 });
  });

  it('recién puesta: la vela de la orden ya abre en el stop o más allá', () => {
    const through = PLAN.stopPrice;
    const result = runAfter([bar(92, through, through + 1, through - 1, through), ...flat(93, 96).map((b) => ({ ...b, open: through, high: through + 0.3, low: through - 0.3, close: through }))]);
    expect(result.trades).toEqual([]);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 0, expired: 0, cancelledGap: 1 });
  });
});

describe('el stop cuenta en la vela del llenado y el TP no', () => {
  it('la vela que llena, toca el stop y supera el TP: sale por stop en esa misma vela', () => {
    const fillCandle = bar(92, 103.5, PLAN.takeProfitPrice + 1, PLAN.stopPrice - 0.2, 103);
    const trade = onlyTrade(runAfter([fillCandle, bar(93, 103, 103.1, 102.9, 103)]));
    expect(trade.exitReason).toBe('stop');
    expect(trade.openedAt).toBe(H(92));
    expect(trade.closedAt).toBe(H(93));
    expect(trade.netPnlUsdt).toBeLessThan(0);
    // taker + deslizamiento en el stop: cerca de 1R perdido, un poco menos por la entrada maker (risk/ dimensiona con taker)
    expect(trade.netPnlUsdt / trade.riskUsdt).toBeLessThan(-0.9);
    expect(trade.netPnlUsdt / trade.riskUsdt).toBeGreaterThan(-1.3);
  });

  it('la vela que llena supera el TP sin tocar el stop: el TP no se evalúa, sigue abierta y toma el TP en la vela siguiente', () => {
    const fillCandle = bar(92, 103.5, PLAN.takeProfitPrice + 1, 102.9, 103.5);
    const nextCandle = bar(93, 103.5, PLAN.takeProfitPrice + 1, 103.2, 103.5);
    const trade = onlyTrade(runAfter([fillCandle, nextCandle]));
    expect(trade.exitReason).toBe('take_profit');
    expect(trade.closedAt).toBe(H(94));
  });
});

describe('funding con la posición abierta', () => {
  // Llenada en la hora 92 (a mitad de la vela) y abierta hasta el final (h97): fin de los datos.
  const calm = (hour: number): Bar => bar(hour, 103.2, 103.5, 102.9, 103.2);
  const after = [bar(92, 103.5, 103.8, 102.9, 103.2), ...[93, 94, 95, 96, 97].map(calm)];

  it('cobra solo las filas posteriores al llenado: ni las anteriores ni la de la propia apertura de la vela del llenado', () => {
    const result = runAfter(after, [row(88, 0.0001), row(92, 0.0001), row(96, 0.0001)]);
    const trade = onlyTrade(result);
    // un solo cobro: el de las 96 h, sobre el precio de marca 103; el largo paga con tasa positiva
    expect(trade.fundingUsdt).toBeCloseTo(-PLAN.quantity * 103 * 0.0001, 12);
    expect(trade.netPnlUsdt).toBeCloseTo(trade.grossPnlUsdt - trade.feesUsdt + trade.fundingUsdt, 10);
  });

  it('una fila con milisegundos de más en la hora de apertura de la vela del llenado tampoco se cobra', () => {
    const late: FundingRateRow = { ...row(92, 0.0001), fundingTime: H(92) + 5 };
    const trade = onlyTrade(runAfter(after, [row(88, 0.0001), late, row(96, 0.0001)]));
    expect(trade.fundingUsdt).toBeCloseTo(-PLAN.quantity * 103 * 0.0001, 12);
  });

  it('cierra lo abierto al terminar los datos (end_of_data) al cierre de la última vela, a mercado', () => {
    const result = runAfter(after);
    const trade = onlyTrade(result);
    expect(trade.exitReason).toBe('end_of_data');
    expect(trade.closedAt).toBe(H(98));
    expect(trade.exitPrice).toBeCloseTo(103.2 * (1 - COSTS.slippageRate), 8);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 1, expired: 0, cancelledGap: 0 });
    expect(result.endReason).toBe('end_of_data');
  });

  it('el patrimonio incluye lo no realizado mientras está abierta', () => {
    const result = runAfter(after);
    const during = result.equity.find((p) => p.t === H(94));
    expect(during?.equityUsdt).not.toBe(20);
  });
});

describe('orden pendiente al terminar los datos', () => {
  it('se descarta y se cuenta como vencida: no hay operación', () => {
    const result = runAfter(above(92, 94));
    expect(result.trades).toEqual([]);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 0, expired: 1, cancelledGap: 0 });
  });
});

describe('corto', () => {
  it('tendencia diaria bajista y ruptura hacia abajo: orden de venta límite que toma el TP', () => {
    const bars = [
      ...flat(0, 88),
      bar(88, 100, 100.1, 99, 99),
      bar(89, 99, 99.1, 98, 98),
      bar(90, 98, 98.1, 97, 97),
      bar(91, 97, 97.1, 96.8, 97),
    ];
    const falling = dailyCandles(SYMBOL, T0 - 80 * DAY_MS, Array.from({ length: 81 }, (_, i) => 140 - i * 0.5));
    const planned = planBreakout(
      { timeframe: '4h', candles: aggregate4h(bars), dailyTrend: 'bajista', decidedAt: H(92), capital: 20, filters: testFilters(SYMBOL) },
      CONFIG_4H,
      defaultRiskConfig,
    );
    if (planned.status !== 'plan') throw new Error(`se esperaba un plan y salió ${planned.status}`);
    const after = [bar(92, 96.5, 97.2, 96.4, 96.8), bar(93, 96.8, 96.9, planned.plan.takeProfitPrice - 1, 96.8), bar(94, 96.8, 96.9, 96.7, 96.8), bar(95, 96.8, 96.9, 96.7, 96.8)];
    const all = [...bars, ...after];
    const result = runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, all, [], falling) }, specFor(all));
    const trade = onlyTrade(result);
    expect(trade.side).toBe('short');
    expect(trade.exitReason).toBe('take_profit');
    expect(trade.netPnlUsdt).toBeGreaterThan(0);
  });
});

describe('variante diaria (1d)', () => {
  const CONFIG_1D: BreakoutConfig = parseBreakoutConfig({ timeframe: '1d', channelCandles: 5, atrWarmupCandles: 14 });
  /** Velas de 1d desde 100 días antes de T0 hasta el día de T0 (incluido): cada cierre sube 0,5 y rompe el canal; `skip` saca un día. */
  function rising1d(skip?: number) {
    const all = dailyCandles(SYMBOL, T0 - 100 * DAY_MS, Array.from({ length: 101 }, (_, i) => 50 + i * 0.5));
    return all.filter((_, i) => i !== skip);
  }
  /** 1h desde T0: la señal sale a las 24 h (00:00 UTC del día siguiente); la entrada es el cierre del día de T0 (100). */
  const hours = (count: number, open: number, high: number, low: number, from = 0): Bar[] => Array.from({ length: count }, (_, i) => bar(from + i, open, high, low, open));

  function run1d(bars: readonly Bar[], candles1d: ReturnType<typeof rising1d>, config: BreakoutConfig = CONFIG_1D): RunResult {
    const spec = specFor(bars);
    return runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars, [], candles1d) }, { ...spec, configs: { ...spec.configs, breakout: config } });
  }

  it('se evalúa a las 00:00 UTC con la orden vale 24 horas: a las 48 h vence y el lugar queda libre', () => {
    // Velas en 100,5 (por encima de la entrada, 100): nunca la atraviesan. Señal a las 24 h (cierre del día de T0), vale hasta las 48 h.
    const result = run1d(hours(54, 100.5, 100.6, 100.4), rising1d());
    // A las 48 h la orden ya venció y el lugar está libre: se vuelve a decidir (acá salta por falta del día cerrado en las velas de 1d).
    expect(result.signals).toEqual([
      { t: H(24), strategy: 'breakout', symbol: SYMBOL, outcome: 'taken' },
      { t: H(48), strategy: 'breakout', symbol: SYMBOL, outcome: 'skipped_gap' },
    ]);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 0, expired: 1, cancelledGap: 0 });
  });

  it('con la orden llena en la primera vela y el TP, cierra la operación diaria', () => {
    const takeProfit = 120;
    const bars = [...hours(24, 100, 100.2, 99.8), bar(24, 100.2, 100.4, 99.9, 100.2), bar(25, 100.2, takeProfit + 5, 100.1, 100.2), ...hours(3, 100.2, 100.3, 100.1, 26)];
    const result = run1d(bars, rising1d());
    const trade = result.trades[0];
    expect(trade?.strategy).toBe('breakout');
    expect(trade?.exitReason).toBe('take_profit');
    expect(trade?.openedAt).toBe(H(24));
    expect(result.signals[0]).toEqual({ t: H(24), strategy: 'breakout', symbol: SYMBOL, outcome: 'taken' });
  });

  it('un hueco de 1d dentro de la ventana salta la evaluación: skipped_gap y ninguna orden', () => {
    // La ventana es de 61 días (atrWarmupCandles 60) y el día faltante (el 45 de 100, a 55 días de T0) queda adentro con la tendencia viva.
    const config = parseBreakoutConfig({ timeframe: '1d', channelCandles: 5, atrWarmupCandles: 60 });
    const bars = hours(30, 100.5, 100.6, 100.4);
    const control = run1d(bars, rising1d(), config);
    expect(control.signals.map((s) => s.outcome)).toEqual(['taken']);
    const gapped = run1d(bars, rising1d(45), config);
    expect(gapped.signals).toEqual([{ t: H(24), strategy: 'breakout', symbol: SYMBOL, outcome: 'skipped_gap' }]);
    expect(gapped.dataNotes.breakoutOrders).toEqual({ placed: 0, filled: 0, expired: 0, cancelledGap: 0 });
  });

  it('sin velas de 1d no hay tendencia diaria y no se evalúa nada', () => {
    const result = run1d(hours(30, 100.5, 100.6, 100.4), []);
    expect(result.signals).toEqual([]);
  });
});

describe('sin el breakout en la corrida', () => {
  it('no agrega el contador de órdenes al resultado', () => {
    const bars = [...PREFIX, ...above(92, 96)];
    const result = runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) }, specFor(bars, { strategies: ['dca'] }));
    expect(result.dataNotes).not.toHaveProperty('breakoutOrders');
  });
});

// --- TB-34, parte 1: bordes, huecos, escalera, combinaciones y no mirar el futuro (agregado por el tester) ---

/** Serie suave de `count` velas de 1h desde T0: tendencia `drift` por hora más una onda; `jump` mete un salto de ±3 cada tantas horas. */
function smoothBars(count: number, drift: number, amp: number, period: number, jump = 0): Bar[] {
  const out: Bar[] = [];
  let prev = 100;
  for (let t = 0; t < count; t += 1) {
    const close = 100 + drift * t + amp * Math.sin(t / period);
    const gap = jump > 0 && t % jump === 0 ? (t % 2 === 0 ? 3 : -3) : 0;
    const open = prev + gap;
    out.push(bar(t, open, Math.max(open, close) + 0.4, Math.min(open, close) - 0.4, close));
    prev = close;
  }
  return out;
}

function runBars(bars: readonly Bar[], over: Partial<RunSpec> = {}): RunResult {
  return runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) }, specFor(bars, over));
}

describe('comisiones y R: números hechos a mano con entrada 103, stop 100,67, TP 107,66, cantidad 0,164 y riesgo 0,39882094', () => {
  it('stop en la vela del llenado: entrada maker, salida a mercado con deslizamiento y comisión taker; R cerca de -1,008', () => {
    // salida 100,67 x (1 - 0,0005) = 100,619665; bruto = -2,380335 x 0,164 = -0,39037494
    // comisiones = 16,892 x 0,0002 + 16,50162506 x 0,0005 = 0,0033784 + 0,00825081 = 0,01162921
    const trade = onlyTrade(runAfter([bar(92, 103.5, 108, 100.5, 103), bar(93, 103, 103.1, 102.9, 103)]));
    expect(trade.exitReason).toBe('stop');
    expect(trade.exitPrice).toBeCloseTo(100.619665, 6);
    expect(trade.grossPnlUsdt).toBeCloseTo(-0.39037494, 6);
    expect(trade.feesUsdt).toBeCloseTo(0.01162921, 6);
    expect(trade.netPnlUsdt).toBeCloseTo(-0.40200415, 6);
    expect(trade.netPnlUsdt / trade.riskUsdt).toBeCloseTo(-1.00798, 4);
  });

  it('TP: entrada maker y TP maker, sin deslizamiento; R cerca de 1,899', () => {
    // bruto = 4,66 x 0,164 = 0,76424; comisiones = 0,0033784 + 17,65624 x 0,0002 = 0,006909648; neto 0,757330352
    const trade = onlyTrade(runAfter([bar(92, 103.5, 103.8, 102.9, 103.2), bar(93, 103.2, 108, 103, 103)]));
    expect(trade.exitReason).toBe('take_profit');
    expect(trade.exitPrice).toBe(107.66);
    expect(trade.feesUsdt).toBeCloseTo(0.006909648, 8);
    expect(trade.netPnlUsdt).toBeCloseTo(0.757330352, 8);
    expect(trade.netPnlUsdt / trade.riskUsdt).toBeCloseTo(1.898923, 4);
  });

  it('la vela de la orden abre por debajo de la límite: entra en la apertura con deslizamiento y comisión taker, no a 103', () => {
    // entrada 102,5 x 1,0005 = 102,55125 (tope 103); bruto = 5,10875 x 0,164 = 0,837835; comisiones = 0,0084092025 (taker) + 0,003531248 (TP maker)
    const trade = onlyTrade(runAfter([bar(92, 102.5, 103.2, 102.4, 103), bar(93, 103, 108, 102.9, 103)]));
    expect(trade.openedAt).toBe(H(92));
    expect(trade.exitReason).toBe('take_profit');
    expect(trade.netPnlUsdt).toBeCloseTo(0.8258945495, 8);
  });
});

describe('bordes del vencimiento y de la cancelación en el motor', () => {
  it('la vela que abre justo en validUntil vence aunque atraviese la límite: no llena', () => {
    const result = runAfter([...quiet(92, 96), bar(96, 104, 104.2, 102, 103.1)]);
    expect(result.trades).toEqual([]);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 0, expired: 1, cancelledGap: 0 });
  });

  it('la vela anterior a validUntil que atraviesa la límite sí llena', () => {
    const result = runAfter([...above(92, 95), bar(95, 104, 104.2, 102.9, 103.5), bar(96, 103.5, 103.6, 103.2, 103.5)]);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 1, expired: 0, cancelledGap: 0 });
    expect(onlyTrade(result).openedAt).toBe(H(95));
  });

  it('una vela pendiente que abre exactamente en el stop cancela la orden', () => {
    const result = runAfter([bar(92, 104, 105, 103.5, 104), bar(93, PLAN.stopPrice, 104, 100, 103), ...above(94, 96)]);
    expect(result.trades).toEqual([]);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 0, expired: 0, cancelledGap: 1 });
  });

  it('una vela pendiente que abre un centavo por encima del stop no cancela: se llena en la apertura como taker', () => {
    const open = PLAN.stopPrice + 0.01;
    const result = runAfter([bar(92, 104, 105, 103.5, 104), bar(93, open, 101, open + 0.05, 100.9), bar(94, 100.9, 101, 100.8, 100.9)]);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 1, expired: 0, cancelledGap: 0 });
    expect(onlyTrade(result).openedAt).toBe(H(93));
  });

  it('una orden cancelada libera su lugar en max_open_bots: otro par con ruptura a las 96 h se toma, y mientras estuvo pendiente se rechazó', () => {
    const through = PLAN.stopPrice - 0.5;
    const solBars = [...PREFIX, bar(92, 104, 105, 103.5, 104), ...[93, 94, 95].map((h) => bar(h, through, through + 0.2, through - 0.2, through))];
    const ethBars = [...PREFIX, ...above(92, 96)];
    const data = { [SYMBOL]: symbolDataFrom1h(SYMBOL, solBars), ETHUSDT: symbolDataFrom1h('ETHUSDT', ethBars) };
    const result = runBacktest(data, { ...specFor(solBars), symbols: [SYMBOL, 'ETHUSDT'] });
    // la de ETHUSDT sale en la última vela del período: queda programada y se descarta, nunca se pone
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 1, filled: 0, expired: 0, cancelledGap: 1 });
    const outcomes = result.signals.map((s) => `${String(s.t)}:${s.symbol}:${s.outcome}`);
    expect(outcomes).toContain(`${SIGNAL_AT}:ETHUSDT:risk_rejected`);
    expect(outcomes).toContain(`${H(96)}:ETHUSDT:taken`);
  });
});

describe('hueco de 1h justo después de la señal', () => {
  it('no hay vela de 1h en la apertura que sigue al cierre de la señal: la orden se descarta (entriesDropped) y no cuenta como puesta', () => {
    // Se saca la hora 92 de las velas de 1h pero las de 4h salen de la serie completa (así la señal de las 92 h existe).
    const all = [...PREFIX, ...above(92, 95)];
    const raw = rawFrom1h(SYMBOL, all);
    const data = assembleSymbolData(SYMBOL, { ...raw, candles1h: raw.candles1h.filter((c) => c.openTime !== H(92)) }, fastRegimeConfig);
    const result = runBacktest({ [SYMBOL]: data }, specFor(all));
    expect(result.signals).toEqual([{ t: SIGNAL_AT, strategy: 'breakout', symbol: SYMBOL, outcome: 'taken' }]);
    expect(result.trades).toEqual([]);
    expect(result.dataNotes.entriesDropped).toBe(1);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 0, filled: 0, expired: 0, cancelledGap: 0 });
  });
});

describe('huecos de 4h con el breakout', () => {
  /** Las velas de 1h sin las horas `[from, to)` (un bloque de 4h entero si están alineadas); las de 4h salen de las 1h que quedan. */
  function withoutBlock(from: number, to: number): RunResult {
    const all = [...PREFIX, ...above(92, 96)];
    const kept = all.filter((b) => b.openTime < H(from) || b.openTime >= H(to));
    // las de 4h se agregan bloque por bloque a mano: aggregate4h agrupa de a 4 velas seguidas y con un hueco se correría
    const blocks: Bar[] = [];
    for (let start = 0; start < 96; start += 4) {
      const inside = all.slice(start, start + 4);
      if (start >= from && start < to) continue;
      blocks.push(...aggregate4h(inside));
    }
    const raw = rawFrom1h(SYMBOL, all);
    const data = assembleSymbolData(
      SYMBOL,
      {
        ...raw,
        candles1h: raw.candles1h.filter((c) => kept.some((b) => b.openTime === c.openTime)),
        candles4h: raw.candles4h.filter((c) => blocks.some((b) => b.openTime === c.openTime)),
      },
      fastRegimeConfig,
    );
    return runBacktest({ [SYMBOL]: data }, specFor(all));
  }

  it('control: sin huecos, la ruptura de las 92 h da señal', () => {
    expect(withoutBlock(0, 0).signals.map((s) => s.outcome)).toContain('taken');
  });

  it('un bloque de 4h faltante dentro de la ventana de 21 velas salta la evaluación: skipped_gap y ninguna orden', () => {
    const result = withoutBlock(40, 44);
    expect(result.signals.find((s) => s.t === SIGNAL_AT)).toEqual({ t: SIGNAL_AT, strategy: 'breakout', symbol: SYMBOL, outcome: 'skipped_gap' });
    expect(result.signals.some((s) => s.outcome === 'taken')).toBe(false);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 0, filled: 0, expired: 0, cancelledGap: 0 });
    expect(result.trades).toEqual([]);
  });

  it('el bloque faltante es justo el de la señal (88 a 91 h): no se evalúa a las 92 h y a las 96 h la ventana todavía cruza el hueco', () => {
    const result = withoutBlock(88, 92);
    expect(result.signals.some((s) => s.t === SIGNAL_AT)).toBe(false);
    expect(result.signals.some((s) => s.outcome === 'taken')).toBe(false);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 0, filled: 0, expired: 0, cancelledGap: 0 });
  });

  it('un hueco más viejo que la ventana (el bloque de 4 a 8 h, con la ventana desde las 8 h) no la cruza: la señal se toma', () => {
    const result = withoutBlock(4, 8);
    expect(result.signals.find((s) => s.t === SIGNAL_AT)).toEqual({ t: SIGNAL_AT, strategy: 'breakout', symbol: SYMBOL, outcome: 'taken' });
  });
});

describe('tendencia diaria sin lectura útil', () => {
  it('sin velas de 1d: no hay señales y las evaluaciones se cuentan como daily_trend_no_data', () => {
    const bars = [...PREFIX, ...above(92, 96)];
    const result = runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars, [], []) }, specFor(bars));
    expect(result.signals).toEqual([]);
    expect(result.noSetups['daily_trend_no_data']).toBeGreaterThan(0);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 0, filled: 0, expired: 0, cancelledGap: 0 });
  });

  it('tendencia diaria ninguna (1d planas): no se evalúa, ni señal ni conteo', () => {
    const bars = [...PREFIX, ...above(92, 96)];
    const flatDays = dailyCandles(SYMBOL, T0 - 80 * DAY_MS, Array.from({ length: 81 }, () => 100));
    const result = runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars, [], flatDays) }, specFor(bars));
    expect(result.signals).toEqual([]);
    expect(result.noSetups).toEqual({});
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 0, filled: 0, expired: 0, cancelledGap: 0 });
  });
});

describe('escalera de capital con el breakout', () => {
  const ladder = { fixedCapital: 20, ladderStages: [{ target: 20.3 }, { target: 21, deposit: 30 }, { target: 200, deposit: 10 }] };
  const bars = smoothBars(300, 0.3, 2, 5);
  const result = runBars(bars, { capitalMode: 'ladder', account: ladder });

  it('el primer TP sube de etapa: el capital con el que se arma la señal siguiente incluye los depósitos y el riesgo crece con él', () => {
    const [first, second] = result.trades;
    if (first === undefined || second === undefined) throw new Error('se esperaban al menos dos operaciones');
    expect(first.capitalAtOpen).toBe(20);
    expect(first.exitReason).toBe('take_profit');
    // 20 + neto del primero + 30 (etapa 2) + 10 (etapa 3: 20,76 + 30 ya supera la meta de 21 y pasa a la etapa 3)
    expect(second.capitalAtOpen).toBeCloseTo(20 + first.netPnlUsdt + 40, 9);
    expect(second.riskUsdt).toBeGreaterThan(first.riskUsdt * 2.5);
    expect(second.riskUsdt).toBeLessThanOrEqual(second.capitalAtOpen * 0.02);
  });

  it('registra las tres etapas, y el patrimonio no cuenta los depósitos como ganancia', () => {
    expect(result.ladder?.stages.map((s) => s.stage)).toEqual([1, 2, 3]);
    const first = result.trades[0];
    if (first === undefined) throw new Error('sin operaciones');
    const afterFirstClose = result.equity.find((p) => p.t === first.closedAt);
    expect(afterFirstClose?.equityUsdt).toBeCloseTo(20 + first.netPnlUsdt, 6);
    expect(result.finalCapital).toBeGreaterThan(result.equity[result.equity.length - 1]?.equityUsdt ?? Infinity);
  });

  it('con la escalera cada orden puesta termina llena, vencida o cancelada', () => {
    const o = result.dataNotes.breakoutOrders;
    expect(o?.placed).toBe((o?.filled ?? 0) + (o?.expired ?? 0) + (o?.cancelledGap ?? 0));
  });

  it('con una meta inalcanzable (sin depósitos) la escalera recompone con el capital realizado y la fija siempre arma con 20', () => {
    const fixed = runBars(bars);
    const stuck = runBars(bars, { capitalMode: 'ladder', account: { fixedCapital: 20, ladderStages: [{ target: 1_000_000 }] } });
    expect(fixed.trades.length).toBeGreaterThan(2);
    expect(fixed.trades.every((t) => t.capitalAtOpen === 20)).toBe(true);
    expect(stuck.trades[0]).toEqual(fixed.trades[0]);
    let realized = 20;
    for (const trade of stuck.trades) {
      expect(trade.capitalAtOpen).toBeCloseTo(realized, 9);
      realized += trade.netPnlUsdt;
    }
    expect(stuck.ladder?.stages).toHaveLength(1);
  });
});

describe('placed = filled + expired + cancelledGap', () => {
  const scenarios: [string, Bar[], Partial<RunSpec>][] = [
    ['llena y toma el TP', [...PREFIX, bar(92, 103.5, 103.8, 102.9, 103.2), bar(93, 103.2, 108, 103, 103)], {}],
    ['vence', [...PREFIX, ...above(92, 100)], {}],
    ['pendiente al final de los datos', [...PREFIX, ...above(92, 94)], {}],
    ['cancelada pendiente', [...PREFIX, bar(92, 104, 105, 103.5, 104), bar(93, 100, 100.2, 99.8, 100)], {}],
    ['cancelada recién puesta', [...PREFIX, bar(92, 100, 100.5, 99.5, 100), bar(93, 100, 100.5, 99.5, 100)], {}],
    ['llena, stop y pendiente al final', [...PREFIX, bar(92, 103.5, 108, 100.5, 103), ...above(93, 98)], {}],
    ['serie suave con subidas y TPs', smoothBars(300, 0.12, 4, 6), {}],
    ['serie suave con saltos', smoothBars(300, 0.2, 3, 7, 11), {}],
    ['serie suave con onda grande', smoothBars(300, 0.1, 8, 10, 7), {}],
    ['escalera con serie suave', smoothBars(300, 0.3, 2, 5), { capitalMode: 'ladder' }],
  ];
  const totals = { placed: 0, filled: 0, expired: 0, cancelledGap: 0 };

  it.each(scenarios)('%s', (_name, bars, over) => {
    const o = runBars(bars, over).dataNotes.breakoutOrders;
    if (o === undefined) throw new Error('falta breakoutOrders');
    expect(o.placed).toBe(o.filled + o.expired + o.cancelledGap);
    expect(o.placed).toBeGreaterThan(0);
    totals.placed += o.placed;
    totals.filled += o.filled;
    totals.expired += o.expired;
    totals.cancelledGap += o.cancelledGap;
  });

  it('los escenarios cubren las tres salidas de una orden (sin esto la igualdad sería trivial)', () => {
    expect(totals.filled).toBeGreaterThan(0);
    expect(totals.expired).toBeGreaterThan(0);
    expect(totals.cancelledGap).toBeGreaterThan(0);
  });

  it('las operaciones cerradas son exactamente las órdenes llenas', () => {
    for (const [, bars, over] of scenarios) {
      const result = runBars(bars, over);
      expect(result.trades.length).toBe(result.dataNotes.breakoutOrders?.filled);
    }
  });
});

describe('DCA y breakout combinados', () => {
  const bars = cycleBars([{ trend: 289, pullback: 6, after: 'tp' }, { trend: 40, pullback: 6, after: 'stop' }, { trend: 40, pullback: 6, after: 'flat' }]);

  function both(strategies: RunSpec['strategies']): RunResult {
    return runBars(bars, { strategies });
  }

  it.each([[['dca', 'breakout']], [['breakout', 'dca']]] as const)('%j: nunca hay dos posiciones a la vez en el par y hay de las dos estrategias', (strategies) => {
    const result = both(strategies);
    const trades = [...result.trades].sort((a, b) => a.openedAt - b.openedAt);
    expect(new Set(trades.map((t) => t.strategy))).toEqual(new Set(['dca', 'breakout']));
    for (let i = 1; i < trades.length; i += 1) {
      expect(trades[i]?.openedAt).toBeGreaterThanOrEqual(trades[i - 1]?.closedAt ?? Infinity);
    }
  });

  it.each([[['dca', 'breakout']], [['breakout', 'dca']]] as const)('%j: en un mismo cierre no sale más de una señal tomada del par', (strategies) => {
    const taken = both(strategies).signals.filter((s) => s.outcome === 'taken');
    expect(new Set(taken.map((s) => s.t)).size).toBe(taken.length);
  });

  it('mientras el breakout tiene la posición, el DCA no abre: la corrida combinada no tiene la operación DCA de las 296 h que la corrida solo DCA sí tiene', () => {
    const dcaOnly = both(['dca']);
    expect(dcaOnly.trades.some((t) => t.strategy === 'dca' && t.openedAt === H(296))).toBe(true);
    const combined = both(['dca', 'breakout']);
    expect(combined.trades.some((t) => t.strategy === 'dca' && t.openedAt === H(296))).toBe(false);
    expect(combined.trades.some((t) => t.strategy === 'breakout' && t.openedAt <= H(296) && t.closedAt > H(296))).toBe(true);
  });

  it('el breakout nunca toca las operaciones del DCA: las del DCA solo salen cuando el par estaba libre y son idénticas a las de la corrida solo DCA', () => {
    const dcaOnly = both(['dca']);
    const combined = both(['dca', 'breakout']);
    for (const dca of combined.trades.filter((t) => t.strategy === 'dca')) {
      expect(dcaOnly.trades).toContainEqual(dca);
    }
  });

  it('sin tendencia diaria usable el breakout no interviene: la corrida combinada da lo mismo que solo DCA, salvo el contador de órdenes', () => {
    const noDaily = (strategies: RunSpec['strategies']): RunResult =>
      runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars, [], dailyCandles(SYMBOL, T0 - 80 * DAY_MS, Array.from({ length: 81 }, () => 100))) }, specFor(bars, { strategies }));
    // con 1d planas la tendencia diaria es ninguna: el DCA tampoco opera, pero las dos corridas tienen que ser idénticas
    const solo = noDaily(['dca']);
    const combined = noDaily(['dca', 'breakout']);
    expect(combined.trades).toEqual(solo.trades);
    expect(combined.signals).toEqual(solo.signals);
    expect(combined.equity).toEqual(solo.equity);
    expect(combined.dataNotes.breakoutOrders).toEqual({ placed: 0, filled: 0, expired: 0, cancelledGap: 0 });
  });

  it('DCA solo y Grid solo no cambian por tener el breakout disponible en la configuración', () => {
    for (const strategies of [['dca'], ['grid']] as const) {
      const without = runBars(bars, { strategies });
      const withConfig = runBars(bars, { strategies, configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig, breakout: CONFIG_4H } });
      expect(withConfig).toEqual(without);
      expect(without.dataNotes).not.toHaveProperty('breakoutOrders');
    }
  });
});

describe('no mira el futuro: datos cortados en D o con otro futuro dan las mismas decisiones hasta D', () => {
  const full = smoothBars(260, 0.12, 4, 6);
  const fullResult = runBars(full);

  it('la serie completa tiene señales, un TP, stops y una operación al final (si no, la prueba sería vacía)', () => {
    expect(fullResult.signals.length).toBeGreaterThanOrEqual(4);
    const reasons = new Set(fullResult.trades.map((t) => t.exitReason));
    expect(reasons).toContain('take_profit');
    expect(reasons).toContain('stop');
    expect(reasons).toContain('end_of_data');
  });

  /** Lo que se decidió y pasó hasta el cierre `D` (ms): señales, patrimonio y operaciones cerradas. */
  function upTo(result: RunResult, D: number) {
    return {
      signals: result.signals.filter((s) => s.t <= D),
      equity: result.equity.filter((p) => p.t <= D),
      closed: result.trades.filter((t) => t.closedAt <= D && t.exitReason !== 'end_of_data'),
    };
  }

  const cuts = [86, 93, 94, 100, 112, 113, 117, 130, 140, 165, 193, 196, 197, 215, 233, 250];

  it.each(cuts)('con velas hasta la hora %i y con velas hasta el final dan lo mismo hasta ese cierre', (hour) => {
    const D = H(hour);
    const cut = runBars(full.slice(0, hour));
    const expected = upTo(fullResult, D);
    const actual = upTo(cut, D);
    expect(actual.signals).toEqual(expected.signals);
    expect(actual.equity).toEqual(expected.equity);
    expect(actual.closed).toEqual(expected.closed.filter((t) => t.exitReason !== 'end_of_data'));
  });

  it.each(cuts)('con otro futuro (un desplome después de la hora %i) las decisiones hasta ese cierre no cambian', (hour) => {
    const D = H(hour);
    const crash = [...full.slice(0, hour), ...full.slice(hour).map((b, i) => bar(hour + i, 60, 61, 59, 60))];
    const alt = runBars(crash);
    const expected = upTo(fullResult, D);
    const actual = upTo(alt, D);
    expect(actual.signals).toEqual(expected.signals);
    expect(actual.equity).toEqual(expected.equity);
    expect(actual.closed).toEqual(expected.closed);
  });

  it('la operación que sigue abierta al cortar los datos existe con los mismos datos de apertura en la corrida completa', () => {
    const cut = runBars(full.slice(0, 120));
    const last = cut.trades.find((t) => t.exitReason === 'end_of_data');
    if (last === undefined) throw new Error('se esperaba una posición abierta al cortar en la hora 120');
    const same = fullResult.trades.find((t) => t.id === last.id);
    expect(same?.openedAt).toBe(last.openedAt);
    expect(same?.capitalAtOpen).toBe(last.capitalAtOpen);
    expect(same?.riskUsdt).toBe(last.riskUsdt);
    expect(same?.side).toBe(last.side);
  });

  it('es determinista: dos corridas con los mismos datos dan exactamente lo mismo', () => {
    expect(runBars(full)).toEqual(fullResult);
  });
});

// --- TB-34, vuelta de QA: vencer antes de decidir (entryValidityCandles 1 y 2, 4h y 1d, DCA, escalera, pausa) ---

describe('vencer antes de decidir: rupturas consecutivas con entryValidityCandles 2', () => {
  /** Escalones de 4h que abren por encima del cierre anterior (la límite nunca se toca) y cierran sobre el canal: hay plan en cada cierre. */
  function stairs(blocks: number): Bar[] {
    const out: Bar[] = [];
    for (let block = 0; block < blocks; block += 1) {
      const base = 104 + block * 2;
      for (let h = 0; h < 4; h += 1) out.push(bar(92 + block * 4 + h, base, base + 0.5, base - 0.1, base + 0.3));
    }
    return out;
  }
  const configs2 = { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig, breakout: { ...CONFIG_4H, entryValidityCandles: 2 } };

  it('con 2 la orden vale 8 h: en el cierre intermedio no hay señal y en el de las 8 h vence y se decide otra vez', () => {
    const result = runAfter(stairs(7), [], { configs: configs2 });
    const taken = result.signals.filter((s) => s.outcome === 'taken').map((s) => s.t);
    expect(taken).toEqual([92, 100, 108, 116].map(H));
    // ninguna evaluación (ni rechazo ni salto) en los cierres de las 96, 104 y 112 h: la pendiente ocupa el par
    expect(result.signals.map((s) => s.t)).toEqual([92, 100, 108, 116].map(H));
    expect(result.trades).toEqual([]);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 4, filled: 0, expired: 4, cancelledGap: 0 });
  });

  it('con 1 hay una señal por cada cierre de 4h: el doble de órdenes que con 2', () => {
    const one = runAfter(stairs(7)).dataNotes.breakoutOrders;
    const two = runAfter(stairs(7), [], { configs: configs2 }).dataNotes.breakoutOrders;
    expect(one).toEqual({ placed: 7, filled: 0, expired: 7, cancelledGap: 0 });
    expect(two?.placed).toBeLessThan(one?.placed ?? 0);
  });

  it('en 1d con 1 hay una orden por día y con 2 una cada dos días', () => {
    const config1d = (validity: number): BreakoutConfig => parseBreakoutConfig({ timeframe: '1d', channelCandles: 5, atrWarmupCandles: 14, entryValidityCandles: validity });
    // 1d que suben 0,5 por día y siguen después de T0: cada cierre diario rompe el canal. Las velas de 1h abren por encima de la límite.
    const days = dailyCandles(SYMBOL, T0 - 100 * DAY_MS, Array.from({ length: 106 }, (_, i) => 50 + i * 0.5));
    const bars: Bar[] = Array.from({ length: 24 * 6 }, (_, i) => bar(i, 110, 110.2, 109.9, 110));
    const run = (validity: number): RunResult => {
      const spec = specFor(bars);
      return runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars, [], days) }, { ...spec, configs: { ...spec.configs, breakout: config1d(validity) } });
    };
    const one = run(1);
    const two = run(2);
    const takenOne = one.signals.filter((s) => s.outcome === 'taken').map((s) => s.t);
    const takenTwo = two.signals.filter((s) => s.outcome === 'taken').map((s) => s.t);
    expect(takenOne).toEqual([24, 48, 72, 96, 120, 144].map(H));
    expect(takenTwo).toEqual([24, 72, 120].map(H));
    for (const o of [one.dataNotes.breakoutOrders, two.dataNotes.breakoutOrders]) {
      expect(o?.placed).toBe((o?.filled ?? 0) + (o?.expired ?? 0) + (o?.cancelledGap ?? 0));
    }
  });
});

describe('vencer antes de decidir: DCA y breakout comparten el par con entryValidityCandles 1 y 2', () => {
  // No hay una serie natural en la que una pendiente venza justo en el cierre en que el DCA decide (se probaron más de 20.000
  // combinaciones sin que coincidan): se barre una familia de series y se verifica lo que no puede pasar nunca.
  const cases: [number, number, number][] = [];
  const seen = { dca: 0, breakout: 0 };
  for (const trend of [55, 62, 70]) for (const pullback of [5, 7, 9]) for (const validity of [1, 2]) cases.push([trend, pullback, validity]);

  it.each(cases)('segundo ciclo de %i subidas y %i retrocesos, orden vigente %i: nunca dos posiciones a la vez ni una señal doble, y las órdenes cierran la cuenta', (trend, pullback, validity) => {
    const bars = cycleBars([{ trend: 289, pullback: 6, after: 'tp' }, { trend, pullback, after: 'flat' }]);
    const configs = { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig, breakout: { ...CONFIG_4H, entryValidityCandles: validity } };
    for (const strategies of [['dca', 'breakout'], ['breakout', 'dca']] as const) {
      const result = runBars(bars, { strategies, configs });
      seen.dca += result.trades.filter((t) => t.strategy === 'dca').length;
      seen.breakout += result.trades.filter((t) => t.strategy === 'breakout').length;
      const sorted = [...result.trades].sort((a, b) => a.openedAt - b.openedAt);
      for (let i = 1; i < sorted.length; i += 1) expect(sorted[i]?.openedAt).toBeGreaterThanOrEqual(sorted[i - 1]?.closedAt ?? Infinity);
      const taken = result.signals.filter((s) => s.outcome === 'taken');
      expect(new Set(taken.map((s) => s.t)).size).toBe(taken.length);
      const o = result.dataNotes.breakoutOrders;
      expect(o?.placed).toBe((o?.filled ?? 0) + (o?.expired ?? 0) + (o?.cancelledGap ?? 0));
      expect(o?.filled).toBe(result.trades.filter((t) => t.strategy === 'breakout').length);
    }
  });

  it('la familia de series tiene operaciones de las dos estrategias (si no, lo anterior no probaría nada)', () => {
    expect(seen.dca).toBeGreaterThan(0);
    expect(seen.breakout).toBeGreaterThan(0);
  });
});

describe('pausa con una orden pendiente', () => {
  it('la cuenta se pausa mientras otro par tiene una pendiente: no hay señales nuevas, la pendiente vence y la corrida termina en paused', () => {
    const risk = { ...defaultRiskConfig, maxOpenPositions: 2, stageDrawdownPause: 0.01 };
    const configs = { grid: defaultGridConfig, dca: defaultDcaConfig, risk, breakout: { ...CONFIG_4H, entryValidityCandles: 3 } };
    // ETH: la orden se llena en la hora 92 y la vela toca el stop (-1R, más del 1% del capital). SOL: la orden nunca se llena y vale 12 h.
    const eth = [...PREFIX, bar(92, 103.5, 108, 100.5, 103), ...above(93, 112)];
    const sol = [...PREFIX, ...above(92, 112)];
    const data = { [SYMBOL]: symbolDataFrom1h(SYMBOL, sol), ETHUSDT: symbolDataFrom1h('ETHUSDT', eth) };
    const result = runBacktest(data, { ...specFor(sol), symbols: ['ETHUSDT', SYMBOL], configs, capitalMode: 'ladder' });
    expect(result.signals.map((x) => `${String((x.t - T0) / HOUR_MS)}:${x.symbol}:${x.outcome}`)).toEqual(['92:ETHUSDT:taken', '92:SOLUSDT:taken', '96:ETHUSDT:risk_rejected']);
    expect(result.endReason).toBe('paused');
    // la corrida no termina al pausar sino cuando vence la pendiente (92 h + 12 h)
    expect(result.equity[result.equity.length - 1]?.t).toBe(H(104));
    expect(result.trades.map((t) => [t.symbol, t.exitReason])).toEqual([['ETHUSDT', 'stop']]);
    expect(result.dataNotes.breakoutOrders).toEqual({ placed: 2, filled: 1, expired: 1, cancelledGap: 0 });
  });
});
