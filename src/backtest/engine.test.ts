// Prueba el motor del backtest (TB-16, parte 6) con velas sintéticas armadas a mano (tests/helpers/backtest-scenarios.ts): tendencia
// alcista con un retroceso que dispara una señal de Futures DCA a las 296 h, y qué pasa después (take profit, stop, cierre por régimen,
// fin de datos). Lo más importante: que no mire el futuro (datos cortados en D o velas posteriores distintas no cambian lo decidido) y
// que sea determinista. También: cuenta fija y escalera, límites de riesgo, entradas programadas, huecos, funding y fin del período.
import { describe, expect, it } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig, type RiskConfig } from '../config/risk.js';
import type { FundingRateRow } from '../exchange/types.js';
import {
  HOUR_MS,
  FOUR_HOURS_MS,
  T0,
  cycleBars,
  dailyCandles,
  fastRegimeConfig,
  flatAfter,
  rawFrom1h,
  symbolDataFrom1h,
  waveAfter,
  type Bar,
  type Cycle,
} from '../../tests/helpers/backtest-scenarios.js';
import { assembleSymbolData } from './data.js';
import { runBacktest, type RunResult, type RunSpec } from './engine.js';

const SYMBOL = 'SOLUSDT';
const COSTS = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 };
/** La señal sale al cierre de la vela 295 (a las 296 h); la posición se abre en la apertura de la vela 296. */
const SIGNAL_T = T0 + 296 * HOUR_MS;
const H = (hours: number): number => T0 + hours * HOUR_MS;

const FIRST: Cycle = { trend: 289, pullback: 6, after: 'tp' };
const withAfter = (cycle: Cycle, after: Cycle['after']): Cycle => ({ ...cycle, after });

function startOf(bars: readonly Bar[]): number {
  const first = bars[0];
  if (first === undefined) throw new Error('sin velas');
  return first.openTime;
}

function endOf(bars: readonly Bar[]): number {
  const last = bars[bars.length - 1];
  if (last === undefined) throw new Error('sin velas');
  return last.openTime + HOUR_MS;
}

function specFor(bars: readonly Bar[], over: Partial<RunSpec> = {}): RunSpec {
  return {
    period: { from: startOf(bars), to: endOf(bars) },
    strategies: ['dca'],
    symbols: [SYMBOL],
    configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig },
    costs: COSTS,
    capitalMode: 'fixed',
    account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
    ...over,
  };
}

function runBars(bars: readonly Bar[], over: Partial<RunSpec> = {}, funding: readonly FundingRateRow[] = []): RunResult {
  return runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars, funding) }, specFor(bars, over));
}

function withRisk(overrides: Partial<RiskConfig>): Partial<RunSpec> {
  return { configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: { ...defaultRiskConfig, ...overrides } } };
}

function row(hours: number, rate: number, markPrice: number | null = 155): FundingRateRow {
  return { symbol: SYMBOL, fundingTime: H(hours), fundingRate: rate, markPrice };
}

function onlyTrade(result: RunResult): RunResult['trades'][number] {
  expect(result.trades).toHaveLength(1);
  const trade = result.trades[0];
  if (trade === undefined) throw new Error('sin operaciones');
  return trade;
}

describe('operación completa: señal, entrada, take profit', () => {
  const bars = cycleBars([FIRST]);
  const result = runBars(bars);

  it('toma la señal en el cierre de la vela de confirmación y abre en la apertura de la siguiente', () => {
    expect(result.signals).toEqual([{ t: SIGNAL_T, strategy: 'dca', symbol: SYMBOL, outcome: 'taken' }]);
    const trade = onlyTrade(result);
    expect(trade.openedAt).toBe(SIGNAL_T);
    expect(trade.side).toBe('long');
    expect(trade.strategy).toBe('dca');
    expect(trade.taken).toBe(true);
    expect(trade.capitalAtOpen).toBe(20);
  });

  it('cierra por take profit en la vela del pico (a las 297 h) con cierre en el fin de esa vela', () => {
    const trade = onlyTrade(result);
    expect(trade.exitReason).toBe('take_profit');
    expect(trade.closedAt).toBe(H(298));
    expect(trade.netPnlUsdt).toBeGreaterThan(0);
    expect(trade.netPnlUsdt).toBeLessThan(trade.grossPnlUsdt);
    expect(result.endReason).toBe('end_of_data');
  });

  it('el capital final es el inicial más el neto, y el patrimonio termina igual (sin posiciones abiertas)', () => {
    const trade = onlyTrade(result);
    expect(result.finalCapital).toBeCloseTo(20 + trade.netPnlUsdt, 9);
    expect(result.equity.at(-1)?.equityUsdt).toBeCloseTo(20 + trade.netPnlUsdt, 9);
  });

  it('un punto de patrimonio por vela de 1h, al cierre de cada una', () => {
    expect(result.equity).toHaveLength(bars.length);
    expect(result.equity[0]?.t).toBe(H(1));
    expect(result.equity.at(-1)?.t).toBe(endOf(bars));
    expect(result.equity.every((p, i) => p.t === H(i + 1))).toBe(true);
  });

  it('antes de la entrada el patrimonio es el capital inicial; con la posición abierta incluye lo no realizado', () => {
    expect(result.equity.slice(0, 295).every((p) => p.equityUsdt === 20)).toBe(true);
    const during = result.equity.find((p) => p.t === H(297));
    expect(during?.equityUsdt).not.toBe(20);
  });

  it('cuenta el plan tomado en el histograma de órdenes DCA', () => {
    const counts = Object.values(result.planStats.dcaOrderCountHistogram);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1);
    expect(result.planStats.gridsHistogram).toEqual({});
    expect(result.planStats.gridsAtMin).toBe(0);
  });

  it('no devuelve la escalera en la corrida fija y no anota pausa', () => {
    expect(result.ladder).toBeUndefined();
    expect(result.stageDrawdownWouldPauseAt).toBeNull();
    expect(result.dataNotes).toEqual({ fundingMarkFallbacks: { [SYMBOL]: 0 }, entriesDropped: 0 });
  });
});

describe('sin mirar el futuro', () => {
  const full = cycleBars([FIRST]);
  const fullWithTail = waveAfter(full, 120);

  it.each([
    ['justo en la señal (296 h)', 296],
    ['con la posición recién abierta (297 h)', 297],
    ['después del take profit (300 h)', 300],
    ['mucho después (400 h)', 400],
  ])('datos y período cortados %s: las operaciones, señales y patrimonio anteriores a D son iguales', (_name, hours) => {
    const D = H(hours);
    const complete = runBars(fullWithTail);
    const cut = runBars(
      fullWithTail.filter((b) => b.openTime < D),
      { period: { from: startOf(fullWithTail), to: D } },
    );
    expect(cut.trades.filter((t) => t.closedAt < D)).toEqual(complete.trades.filter((t) => t.closedAt < D));
    expect(cut.signals.filter((s) => s.t <= D)).toEqual(complete.signals.filter((s) => s.t <= D));
    const cutPoints = cut.equity.filter((p) => p.t <= D);
    expect(cutPoints.length).toBeGreaterThan(0);
    expect(cutPoints).toEqual(complete.equity.slice(0, cutPoints.length));
  });

  it('los datos cortados con la posición abierta la cierran al final (end_of_data) y los completos siguen hasta el take profit', () => {
    const D = H(297);
    const cut = runBars(
      fullWithTail.filter((b) => b.openTime < D),
      { period: { from: startOf(fullWithTail), to: D } },
    );
    expect(onlyTrade(cut).exitReason).toBe('end_of_data');
    expect(onlyTrade(cut).closedAt).toBe(D);
    expect(runBars(fullWithTail).trades[0]?.exitReason).toBe('take_profit');
  });

  it.each([
    ['take profit', [withAfter(FIRST, 'tp')]],
    ['stop', [withAfter(FIRST, 'stop')]],
    ['posición abierta', [withAfter(FIRST, 'flat')]],
  ])('cambiar las velas posteriores a la señal (%s) no cambia la decisión ni el plan tomados en T', (_name, cycles) => {
    const variant = runBars(cycleBars(cycles));
    const baseline = runBars(full);
    expect(variant.signals.filter((s) => s.t <= SIGNAL_T)).toEqual(baseline.signals.filter((s) => s.t <= SIGNAL_T));
    const a = onlyTrade(variant);
    const b = onlyTrade(baseline);
    expect(a.openedAt).toBe(b.openedAt);
    expect(a.riskUsdt).toBe(b.riskUsdt);
    expect(a.totalOrders).toBe(b.totalOrders);
    expect(a.capitalAtOpen).toBe(b.capitalAtOpen);
  });

  it('un desplome o una suba brutal después de T tampoco cambia la señal', () => {
    const scale = (factor: number): Bar[] =>
      full.map((b) =>
        b.openTime <= H(296)
          ? b
          : { ...b, open: b.open * factor, high: b.high * factor, low: b.low * factor, close: b.close * factor },
      );
    const baseline = runBars(full);
    for (const factor of [0.3, 3]) {
      const variant = runBars(scale(factor));
      expect(variant.signals.filter((s) => s.t <= SIGNAL_T)).toEqual(baseline.signals.filter((s) => s.t <= SIGNAL_T));
      expect(variant.trades[0]?.openedAt).toBe(SIGNAL_T);
      expect(variant.trades[0]?.riskUsdt).toBe(onlyTrade(baseline).riskUsdt);
    }
  });

  it('el período empieza en `from`: las velas anteriores son solo historia (la señal es la misma)', () => {
    const baseline = runBars(fullWithTail);
    const later = runBars(fullWithTail, { period: { from: H(250), to: endOf(fullWithTail) } });
    expect(later.signals).toEqual(baseline.signals);
    expect(later.trades).toEqual(baseline.trades);
    expect(later.equity[0]?.t).toBe(H(251));
  });
});

describe('determinismo', () => {
  it('dos corridas iguales dan el mismo resultado', () => {
    const bars = waveAfter(cycleBars([withAfter(FIRST, 'stop'), { trend: 10, pullback: 4, after: 'tp' }]), 60);
    const funding = [row(100, 0.0001), row(300, 0.0002, null), row(308, -0.0001)];
    const a = runBars(bars, {}, funding);
    const b = runBars(bars, {}, funding);
    expect(a.trades.length).toBeGreaterThan(0);
    expect(a).toEqual(b);
  });

  it('correr dos veces con los mismos datos cargados no los modifica', () => {
    const bars = cycleBars([FIRST]);
    const data = { [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) };
    const before = structuredClone(data);
    const first = runBacktest(data, specFor(bars));
    const second = runBacktest(data, specFor(bars));
    expect(first).toEqual(second);
    expect(data).toEqual(before);
  });
});

describe('cuenta fija', () => {
  it('con dos pérdidas no pausa: el capital de las señales sigue en $20 y anota cuándo habría pausado', () => {
    const bars = cycleBars([withAfter(FIRST, 'stop'), { trend: 5, pullback: 3, after: 'stop' }]);
    const result = runBars(bars, withRisk({ stageDrawdownPause: 0.02 }));
    expect(result.trades.map((t) => t.exitReason)).toEqual(['stop', 'stop']);
    expect(result.endReason).toBe('end_of_data');
    expect(result.trades.every((t) => t.capitalAtOpen === 20)).toBe(true);
    expect(result.stageDrawdownWouldPauseAt).toBe(result.trades[0]?.closedAt);
    expect(result.signals.map((s) => s.outcome)).toEqual(['taken', 'taken']);
  });

  it('con el 30% por defecto y dos pérdidas chicas nunca habría pausado', () => {
    const bars = cycleBars([withAfter(FIRST, 'stop'), { trend: 5, pullback: 3, after: 'stop' }]);
    const result = runBars(bars);
    expect(result.trades).toHaveLength(2);
    expect(result.stageDrawdownWouldPauseAt).toBeNull();
  });
});

describe('escalera', () => {
  it('una ganancia que llega a la meta sube a la etapa 2 con el depósito, y el patrimonio no lo cuenta como ganancia', () => {
    const account = { fixedCapital: 20, ladderStages: [{ target: 20.01 }, { deposit: 15, target: 1000 }] };
    const bars = cycleBars([FIRST]);
    const result = runBars(bars, { capitalMode: 'ladder', account });
    const trade = onlyTrade(result);
    expect(result.endReason).toBe('end_of_data');
    expect(result.finalCapital).toBeCloseTo(20 + 15 + trade.netPnlUsdt, 9);
    expect(result.equity.at(-1)?.equityUsdt).toBeCloseTo(20 + trade.netPnlUsdt, 9);
    expect(result.ladder?.stages).toHaveLength(2);
    expect(result.ladder?.stages[0]).toMatchObject({ stage: 1, start: startOf(bars), startCapital: 20, end: trade.closedAt });
    expect(result.ladder?.stages[0]?.endCapital).toBeCloseTo(20 + trade.netPnlUsdt, 9);
    expect(result.ladder?.stages[1]?.startCapital).toBeCloseTo(35 + trade.netPnlUsdt, 9);
    expect(result.ladder?.stages[1]?.end).toBeUndefined();
  });

  it('el patrimonio no sube $15 en el punto del depósito', () => {
    const account = { fixedCapital: 20, ladderStages: [{ target: 20.01 }, { deposit: 15, target: 1000 }] };
    const result = runBars(cycleBars([FIRST]), { capitalMode: 'ladder', account });
    const max = Math.max(...result.equity.map((p) => p.equityUsdt));
    expect(max).toBeLessThan(21);
  });

  it('llegar a la meta de la última etapa termina la corrida con goal_reached y cierra lo abierto', () => {
    const account = { fixedCapital: 20, ladderStages: [{ target: 20.01 }] };
    const bars = cycleBars([FIRST, { trend: 10, pullback: 4, after: 'tp' }]);
    const result = runBars(bars, { capitalMode: 'ladder', account });
    expect(result.endReason).toBe('goal_reached');
    expect(result.trades).toHaveLength(1);
    expect(result.signals).toHaveLength(1); // la segunda señal no llega a evaluarse
    expect(result.equity.at(-1)?.t).toBe(onlyTrade(result).closedAt);
    expect(result.ladder?.stages).toHaveLength(1);
    expect(result.ladder?.stages[0]?.endCapital).toBeCloseTo(result.finalCapital, 9);
  });

  it('una caída más allá del límite de la etapa pausa: la siguiente señal se rechaza con stage_drawdown y la corrida termina en paused', () => {
    const bars = cycleBars([withAfter(FIRST, 'stop'), { trend: 5, pullback: 3, after: 'tp' }]);
    const result = runBars(bars, { capitalMode: 'ladder', ...withRisk({ stageDrawdownPause: 0.02 }) });
    expect(result.endReason).toBe('paused');
    expect(result.trades.map((t) => t.exitReason)).toEqual(['stop']);
    expect(result.signals.map((s) => [s.outcome, s.code])).toEqual([
      ['taken', undefined],
      ['risk_rejected', 'risk:stage_drawdown'],
    ]);
    expect(result.finalCapital).toBeLessThan(20);
    expect(result.equity.at(-1)?.t).toBeLessThan(endOf(bars)); // no sigue recorriendo velas después de pausar
  });

  it('con la pausa al 30% por defecto, una pérdida del ~5% no pausa y la señal siguiente se arma con el capital actual: no se rechaza por worst_case_loss', () => {
    const bars = cycleBars([withAfter(FIRST, 'stop'), { trend: 5, pullback: 3, after: 'tp' }]);
    const result = runBars(bars, { capitalMode: 'ladder' });
    expect(result.endReason).toBe('end_of_data');
    expect(result.signals.map((s) => [s.outcome, s.code])).toEqual([
      ['taken', undefined],
      ['taken', undefined],
    ]);
    expect(result.signals.some((s) => s.code === 'risk:worst_case_loss')).toBe(false);
    expect(result.trades).toHaveLength(2);
  });
});

describe('pérdidas del día (daily_losses)', () => {
  it('con límite de 1 pérdida, una segunda señal del mismo día UTC se rechaza con risk:daily_losses', () => {
    const bars = cycleBars([withAfter(FIRST, 'stop'), { trend: 5, pullback: 3, after: 'stop' }]);
    const result = runBars(bars, withRisk({ maxConsecutiveLossesPerDay: 1 }));
    const [first, second] = result.signals;
    expect(first?.outcome).toBe('taken');
    expect(second).toMatchObject({ outcome: 'risk_rejected', code: 'risk:daily_losses' });
    expect(new Date(second?.t ?? 0).toISOString().slice(0, 10)).toBe(new Date(first?.t ?? 0).toISOString().slice(0, 10));
    expect(result.trades).toHaveLength(1);
  });

  it('la misma situación al día UTC siguiente se toma: las pérdidas de ayer no cuentan', () => {
    const bars = cycleBars([withAfter(FIRST, 'stop'), { trend: 10, pullback: 4, after: 'tp' }]);
    const result = runBars(bars, withRisk({ maxConsecutiveLossesPerDay: 1 }));
    const [first, second] = result.signals;
    expect(first?.outcome).toBe('taken');
    expect(second?.outcome).toBe('taken');
    expect(new Date(second?.t ?? 0).toISOString().slice(0, 10)).not.toBe(new Date(first?.t ?? 0).toISOString().slice(0, 10));
    expect(result.trades).toHaveLength(2);
  });

  it('con el límite por defecto (2) una sola pérdida no frena la siguiente señal del día', () => {
    const bars = cycleBars([withAfter(FIRST, 'stop'), { trend: 5, pullback: 3, after: 'tp' }]);
    const result = runBars(bars);
    expect(result.signals.map((s) => s.outcome)).toEqual(['taken', 'taken']);
  });
});

describe('bots abiertos y entradas programadas', () => {
  const bars = cycleBars([withAfter(FIRST, 'flat')]);
  const both = { symbols: ['AAAUSDT', 'BBBUSDT'] };
  const data = {
    AAAUSDT: symbolDataFrom1h('AAAUSDT', bars),
    BBBUSDT: symbolDataFrom1h('BBBUSDT', bars),
  };

  it('una entrada programada cuenta para max_open_bots: con límite 1 la segunda señal del mismo T se rechaza', () => {
    const result = runBacktest(data, specFor(bars, both));
    expect(result.signals).toEqual([
      { t: SIGNAL_T, strategy: 'dca', symbol: 'AAAUSDT', outcome: 'taken' },
      { t: SIGNAL_T, strategy: 'dca', symbol: 'BBBUSDT', outcome: 'risk_rejected', code: 'risk:max_open_bots' },
    ]);
    expect(result.trades.map((t) => t.symbol)).toEqual(['AAAUSDT']);
  });

  it('el orden de los pares decide cuál se toma', () => {
    const result = runBacktest(data, specFor(bars, { symbols: ['BBBUSDT', 'AAAUSDT'] }));
    expect(result.trades.map((t) => t.symbol)).toEqual(['BBBUSDT']);
    expect(result.signals[1]).toMatchObject({ symbol: 'AAAUSDT', code: 'risk:max_open_bots' });
  });

  it('un par que no está en los datos es un error claro', () => {
    expect(() => runBacktest(data, specFor(bars, { symbols: ['XXXUSDT'] }))).toThrow(/XXXUSDT/);
  });
});

describe('cierre por la recomendación de cerrar', () => {
  // La señal sale a las 296 h; después el mercado oscila y el ADX de 4h baja de 20: shouldCloseDca recomienda cerrar en un cierre de 4h.
  const bars = waveAfter(cycleBars([withAfter(FIRST, 'flat')]), 200);
  const baseline = runBars(bars);

  it('cierra con close_signal en la apertura de la vela siguiente a un cierre de 4h', () => {
    const trade = onlyTrade(baseline);
    expect(trade.exitReason).toBe('close_signal');
    expect(trade.closedAt % FOUR_HOURS_MS).toBe(0);
    expect(trade.closedAt).toBeGreaterThan(H(308));
  });

  it('sale al precio de apertura de esa vela (con deslizamiento), no al cierre de la vela de la señal', () => {
    const closedAt = onlyTrade(baseline).closedAt;
    const index = (closedAt - T0) / HOUR_MS;
    const previous = bars[index - 1];
    const next = bars[index];
    if (previous === undefined || next === undefined) throw new Error('fuera de las velas');
    const gap = previous.close + 0.8;
    const gapped = bars.map((b, i) => (i === index ? { ...b, open: gap, high: Math.max(b.high, gap + 0.2) } : b));
    const result = runBars(gapped);
    const trade = onlyTrade(result);
    expect(trade.exitReason).toBe('close_signal');
    expect(trade.closedAt).toBe(closedAt); // la decisión no depende de la vela donde se ejecuta
    expect(trade.exitPrice).toBeCloseTo(gap * (1 - COSTS.slippageRate), 1);
    expect(Math.abs(trade.exitPrice - previous.close)).toBeGreaterThan(0.5);
  });
});

describe('huecos', () => {
  function withMissing1h(bars: readonly Bar[], hours: readonly number[], symbol = SYMBOL) {
    const raw = rawFrom1h(symbol, bars);
    const missing = new Set(hours.map(H));
    return assembleSymbolData(symbol, { ...raw, candles1h: raw.candles1h.filter((c) => !missing.has(c.openTime)) }, fastRegimeConfig);
  }

  it('un hueco de 1h dentro de la ventana saltea la evaluación (skipped_gap) y no toma señal', () => {
    const bars = cycleBars([FIRST]);
    const result = runBacktest({ [SYMBOL]: withMissing1h(bars, [150]) }, specFor(bars));
    expect(result.signals.length).toBeGreaterThan(0);
    expect(result.signals.every((s) => s.outcome === 'skipped_gap')).toBe(true);
    expect(result.signals.some((s) => s.t === SIGNAL_T)).toBe(true);
    expect(result.trades).toEqual([]);
  });

  it('cuando el hueco sale de la ventana de velas, la señal vuelve a tomarse', () => {
    const bars = cycleBars([FIRST]);
    const result = runBacktest({ [SYMBOL]: withMissing1h(bars, [20]) }, specFor(bars, { historyCandles: 250 }));
    const skipped = result.signals.filter((s) => s.outcome === 'skipped_gap');
    const taken = result.signals.filter((s) => s.outcome === 'taken');
    expect(skipped.length).toBeGreaterThan(0);
    expect(skipped.every((s) => s.t < SIGNAL_T)).toBe(true);
    expect(taken).toEqual([{ t: SIGNAL_T, strategy: 'dca', symbol: SYMBOL, outcome: 'taken' }]);
    expect(result.trades).toHaveLength(1);
  });

  it('un hueco de 4h dentro de la ventana también saltea', () => {
    const bars = cycleBars([FIRST]);
    const raw = rawFrom1h(SYMBOL, bars);
    const data = assembleSymbolData(SYMBOL, { ...raw, candles4h: raw.candles4h.filter((_, i) => i !== 30) }, fastRegimeConfig);
    const result = runBacktest({ [SYMBOL]: data }, specFor(bars));
    expect(result.signals.some((s) => s.t === SIGNAL_T && s.outcome === 'skipped_gap')).toBe(true);
    expect(result.trades).toEqual([]);
  });

  it('la posición queda quieta en el hueco: sin la vela del pico no hay take profit y no hay punto de patrimonio en esa hora', () => {
    const bars = flatAfter(cycleBars([FIRST]), 10);
    const result = runBacktest({ [SYMBOL]: withMissing1h(bars, [297]) }, specFor(bars));
    const trade = onlyTrade(result);
    expect(trade.exitReason).toBe('end_of_data');
    expect(trade.closedAt).toBe(endOf(bars));
    expect(result.equity.some((p) => p.t === H(298))).toBe(false);
    expect(result.equity).toHaveLength(bars.length - 1);
  });
});

describe('fin de datos y fin del período', () => {
  it('cierra lo abierto al cierre de la última vela (end_of_data) con el precio de cierre y deslizamiento', () => {
    const bars = cycleBars([withAfter(FIRST, 'flat')]);
    const result = runBars(bars);
    const trade = onlyTrade(result);
    const last = bars[bars.length - 1];
    expect(trade.exitReason).toBe('end_of_data');
    expect(trade.closedAt).toBe(endOf(bars));
    expect(trade.exitPrice).toBeCloseTo((last?.close ?? 0) * (1 - COSTS.slippageRate), 1);
    expect(result.endReason).toBe('end_of_data');
    expect(result.finalCapital).toBeCloseTo(20 + trade.netPnlUsdt, 9);
  });

  it('las velas posteriores a `period.to` no se usan', () => {
    const bars = flatAfter(cycleBars([withAfter(FIRST, 'flat')]), 50);
    const to = H(320);
    const result = runBars(bars, { period: { from: startOf(bars), to } });
    expect(onlyTrade(result).closedAt).toBe(to);
    expect(result.equity.at(-1)?.t).toBe(to);
  });

  it('una entrada programada en el último cierre no se puede abrir y se cuenta en entriesDropped', () => {
    const bars = cycleBars([FIRST]).filter((b) => b.openTime < SIGNAL_T);
    const result = runBars(bars);
    expect(result.trades).toEqual([]);
    expect(result.signals).toEqual([{ t: SIGNAL_T, strategy: 'dca', symbol: SYMBOL, outcome: 'taken' }]);
    expect(result.dataNotes.entriesDropped).toBe(1);
  });

  it('sin velas en el período no hay operaciones ni patrimonio', () => {
    const bars = cycleBars([FIRST]);
    const result = runBars(bars, { period: { from: endOf(bars), to: endOf(bars) + 10 * HOUR_MS } });
    expect(result.trades).toEqual([]);
    expect(result.equity).toEqual([]);
    expect(result.finalCapital).toBe(20);
  });
});

describe('funding', () => {
  const bars = cycleBars([withAfter(FIRST, 'flat')]); // la posición se abre a las 296 h y sigue abierta hasta las 308 h

  it('sin filas de funding la operación no paga ni cobra', () => {
    expect(onlyTrade(runBars(bars)).fundingUsdt).toBe(0);
  });

  it('una tasa positiva la paga el largo; una fila aplica por cada cobro con la posición abierta', () => {
    const one = onlyTrade(runBars(bars, {}, [row(300, 0.001)])).fundingUsdt;
    const two = onlyTrade(runBars(bars, {}, [row(300, 0.001), row(304, 0.001)])).fundingUsdt;
    expect(one).toBeLessThan(0);
    expect(two).toBeCloseTo(2 * one, 9);
  });

  it('una tasa negativa la cobra el largo', () => {
    expect(onlyTrade(runBars(bars, {}, [row(300, -0.001)])).fundingUsdt).toBeGreaterThan(0);
  });

  it('las filas de antes de la entrada y de después del cierre no aplican', () => {
    const base = onlyTrade(runBars(bars, {}, [row(300, 0.001)])).fundingUsdt;
    const extra = onlyTrade(runBars(bars, {}, [row(100, 0.0001), row(250, 0.0001), row(300, 0.001)])).fundingUsdt;
    expect(extra).toBe(base);
    const closed = runBars(cycleBars([FIRST]), {}, [row(310, 0.001)]); // el take profit cierra a las 298 h
    expect(onlyTrade(closed).fundingUsdt).toBe(0);
    const afterClose = runBars(flatAfter(cycleBars([FIRST]), 20), {}, [row(305, 0.001)]);
    expect(onlyTrade(afterClose).fundingUsdt).toBe(0);
  });

  it('una fila con markPrice null usa la apertura de la vela de esa hora y suma a fundingMarkFallbacks', () => {
    const open = bars[300]?.open ?? 0;
    const fallback = runBars(bars, {}, [row(300, 0.001, null)]);
    const explicit = runBars(bars, {}, [row(300, 0.001, open)]);
    expect(fallback.dataNotes.fundingMarkFallbacks).toEqual({ [SYMBOL]: 1 });
    expect(explicit.dataNotes.fundingMarkFallbacks).toEqual({ [SYMBOL]: 0 });
    expect(onlyTrade(fallback).fundingUsdt).toBeCloseTo(onlyTrade(explicit).fundingUsdt, 12);
    expect(onlyTrade(fallback).fundingUsdt).not.toBe(0);
  });

  it('un markPrice null antes de la entrada no se cuenta como respaldo', () => {
    const result = runBars(bars, {}, [row(100, 0.001, null), row(300, 0.001, 155)]);
    expect(result.dataNotes.fundingMarkFallbacks).toEqual({ [SYMBOL]: 0 });
  });

  it('la tasa de decisión es la última liquidada con fundingTime <= T (inclusive)', () => {
    const noBars = cycleBars([FIRST]);
    // una tasa enorme hace que los costos superen el 20% de la ganancia esperada: risk:cost_to_profit
    const seen = runBars(noBars, {}, [row(290, 0.0001), row(296, 0.05)]);
    expect(seen.signals).toEqual([{ t: SIGNAL_T, strategy: 'dca', symbol: SYMBOL, outcome: 'risk_rejected', code: 'risk:cost_to_profit' }]);
    // la misma fila un milisegundo después de T todavía no se conoce
    const notYet = runBars(noBars, {}, [row(290, 0.0001), { ...row(296, 0.05), fundingTime: SIGNAL_T + 1 }]);
    expect(notYet.signals.map((s) => s.outcome)).toEqual(['taken']);
  });

  it('manda la última tasa y no la más alta: una tasa vieja enorme seguida de una normal no rechaza', () => {
    const noBars = cycleBars([FIRST]);
    expect(runBars(noBars, {}, [row(280, 0.05), row(288, 0.0001)]).signals.map((s) => s.outcome)).toEqual(['taken']);
    expect(runBars(noBars, {}, [row(280, 0.0001), row(288, 0.05)]).signals.map((s) => s.code)).toEqual(['risk:cost_to_profit']);
  });
});

describe('Futures Grid neutral', () => {
  it('se evalúa en un cierre de 4h con mercado lateral y abre en la apertura siguiente', () => {
    const seed: Bar[] = [{ openTime: T0, open: 100, high: 100.2, low: 99.8, close: 100 }];
    const bars = waveAfter(seed, 600, 2, 20);
    const result = runBars(bars, { strategies: ['grid'] });
    const taken = result.signals.filter((s) => s.outcome === 'taken');
    expect(taken).toHaveLength(1);
    expect((taken[0]?.t ?? 1) % FOUR_HOURS_MS).toBe(0);
    const trade = onlyTrade(result);
    expect(trade.strategy).toBe('grid');
    expect(trade.side).toBe('neutral');
    expect(trade.openedAt).toBe(taken[0]?.t);
    const grids = Object.values(result.planStats.gridsHistogram).reduce((a, b) => a + b, 0);
    expect(grids).toBe(1);
  });

  it('no evalúa el Grid en una tendencia alcista (no hay señales del Grid)', () => {
    const result = runBars(cycleBars([FIRST]), { strategies: ['grid'] });
    expect(result.signals).toEqual([]);
    expect(result.trades).toEqual([]);
  });
});

describe('filtro de tendencia diaria (TB-32)', () => {
  const DAY = 24 * HOUR_MS;
  /** Los días de las velas de 1d empiezan 60 días antes de T0 (índice 0 = día −60). */
  const DAYS_BEFORE = 60;
  /** La señal del escenario del borde sale en T = 2024-01-14 00:00 UTC, justo cuando cierra el día 12 (el 13 de enero). */
  const EDGE: Cycle = { trend: 305, pullback: 6, after: 'tp' };
  const EDGE_T = H(312);

  /** 74 cierres diarios planos en 100 (sin ruptura: `ninguna`) con los cierres pedidos en el día `d` (0 = 1 de enero). */
  function dailyWith(changes: Record<number, number>) {
    const closes = Array.from({ length: DAYS_BEFORE + 14 }, (_, i) => changes[i - DAYS_BEFORE] ?? 100);
    return dailyCandles(SYMBOL, T0 - DAYS_BEFORE * DAY, closes);
  }

  function runWithDaily(bars: readonly Bar[], candles1d: ReturnType<typeof dailyWith>): RunResult {
    return runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars, [], candles1d) }, specFor(bars));
  }

  it('con tendencia diaria alcista toma el long (el escenario base)', () => {
    const bars = cycleBars([FIRST]);
    expect(runWithDaily(bars, dailyWith({ 5: 105 })).signals).toEqual([{ t: SIGNAL_T, strategy: 'dca', symbol: SYMBOL, outcome: 'taken' }]);
  });

  it('con tendencia diaria bajista no hay señal, ni rechazo ni operación: el setup no existe', () => {
    const bars = cycleBars([FIRST]);
    const result = runWithDaily(bars, dailyWith({ 5: 95 }));
    expect(result.signals).toEqual([]);
    expect(result.trades).toEqual([]);
  });

  it('sin tendencia diaria (sin ruptura del canal) no hay señal', () => {
    const bars = cycleBars([FIRST]);
    const result = runWithDaily(bars, dailyWith({}));
    expect(result.signals).toEqual([]);
    expect(result.trades).toEqual([]);
  });

  it('sin velas diarias no hay señal (ninguna)', () => {
    const bars = cycleBars([FIRST]);
    expect(runWithDaily(bars, []).signals).toEqual([]);
  });

  it('a las 00:00 UTC exactas cuenta el día que acaba de cerrar: la ruptura alcista del día 12 habilita la señal de T = 00:00 del día 13', () => {
    const bars = cycleBars([EDGE]);
    const result = runWithDaily(bars, dailyWith({ 12: 105 }));
    expect(result.signals).toEqual([{ t: EDGE_T, strategy: 'dca', symbol: SYMBOL, outcome: 'taken' }]);
    expect(onlyTrade(result).openedAt).toBe(EDGE_T);
  });

  it('el día en curso nunca cuenta: una ruptura alcista del día 13 (todavía abierto en T) no habilita la señal', () => {
    const bars = cycleBars([EDGE]);
    const result = runWithDaily(bars, dailyWith({ 13: 105 }));
    expect(result.signals).toEqual([]);
    expect(result.trades).toEqual([]);
  });

  it('la ruptura bajista del día 12, cerrada en T, ya frena el long en T', () => {
    const bars = cycleBars([EDGE]);
    const result = runWithDaily(bars, dailyWith({ 5: 105, 12: 95 }));
    expect(result.signals).toEqual([]);
  });

  it('la ruptura bajista del día 13, que todavía no cerró, no frena el long en T', () => {
    const bars = cycleBars([EDGE]);
    const result = runWithDaily(bars, dailyWith({ 5: 105, 13: 95 }));
    expect(result.signals).toEqual([{ t: EDGE_T, strategy: 'dca', symbol: SYMBOL, outcome: 'taken' }]);
  });

  it('cambiar las velas diarias posteriores a T no cambia la señal tomada en T', () => {
    const bars = cycleBars([EDGE]);
    const a = runWithDaily(bars, dailyWith({ 12: 105 }));
    const b = runWithDaily(bars, dailyWith({ 12: 105, 13: 50 }));
    expect(b.signals).toEqual(a.signals);
  });
});

describe('sin setup por la tendencia diaria: se cuentan por código sin ser señales (TB-32)', () => {
  const DAY = 24 * HOUR_MS;
  const bars = cycleBars([FIRST]);
  /** Cierres diarios planos en 100 desde 60 días antes de T0, con los cambios pedidos por día (0 = 1 de enero). */
  function daily(changes: Record<number, number>, length = 74) {
    return dailyCandles(SYMBOL, T0 - 60 * DAY, Array.from({ length }, (_, i) => changes[i - 60] ?? 100));
  }
  const runDaily = (candles1d: ReturnType<typeof daily>): RunResult =>
    runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars, [], candles1d) }, specFor(bars));

  it('con la tendencia diaria en contra cuenta daily_trend_against y no emite señales', () => {
    const result = runDaily(daily({ 5: 95 }));
    expect(result.noSetups['daily_trend_against']).toBeGreaterThan(0);
    expect(Object.keys(result.noSetups)).toEqual(['daily_trend_against']);
    expect(result.signals).toEqual([]);
  });

  it('sin ruptura del canal cuenta daily_trend_none', () => {
    const result = runDaily(daily({}));
    expect(result.noSetups['daily_trend_none']).toBeGreaterThan(0);
    expect(Object.keys(result.noSetups)).toEqual(['daily_trend_none']);
    expect(result.signals).toEqual([]);
  });

  it('sin velas diarias, o con el canal sin completar, cuenta daily_trend_no_data y no daily_trend_none', () => {
    expect(Object.keys(runDaily([]).noSetups)).toEqual(['daily_trend_no_data']);
    // solo 30 días antes de T0: el canal de 50 días no tiene lectura todavía
    const short = dailyCandles(SYMBOL, T0 - 30 * DAY, Array.from({ length: 44 }, () => 100));
    expect(Object.keys(runDaily(short).noSetups)).toEqual(['daily_trend_no_data']);
  });

  it('un hueco en las velas diarias reinicia el canal: vuelve a ser daily_trend_no_data', () => {
    const full = daily({ 5: 105 });
    const withGap = full.filter((_, i) => i !== 70); // día 10 de enero: faltan 51 días seguidos hacia atrás
    const result = runDaily(withGap);
    expect(result.noSetups['daily_trend_no_data']).toBeGreaterThan(0);
    expect(result.signals).toEqual([]);
  });

  it('con la tendencia a favor no cuenta nada y la señal sale', () => {
    const result = runDaily(daily({ 5: 105 }));
    expect(result.noSetups).toEqual({});
    expect(result.signals).toHaveLength(1);
  });
});

describe('DCA con la configuración de antes de TB-32 (2 a 5 órdenes, sin stop mínimo, filtro diario apagado)', () => {
  const DAY = 24 * HOUR_MS;
  const bars = cycleBars([FIRST]);
  const legacy = { ...defaultDcaConfig, minDcaOrders: 2, maxDcaOrders: 5, minStopDistancePct: 0, dailyTrendFilter: false };
  const legacySpec = (): RunSpec => specFor(bars, { configs: { grid: defaultGridConfig, dca: legacy, risk: defaultRiskConfig } });
  const withDaily = (closes: number[]): RunResult =>
    runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars, [], dailyCandles(SYMBOL, T0 - 60 * DAY, closes)) }, legacySpec());
  const flat = Array.from({ length: 74 }, () => 100);

  it('da el mismo resultado con tendencia diaria alcista, bajista, sin ruptura o sin velas: el filtro apagado no la mira', () => {
    const rising = withDaily(flat.map((c, i) => (i >= 65 ? 105 : c)));
    const falling = withDaily(flat.map((c, i) => (i >= 65 ? 95 : c)));
    const none = withDaily(flat);
    const empty = runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars, [], []) }, legacySpec());
    expect(rising.trades).toHaveLength(1);
    expect(falling).toEqual(rising);
    expect(none).toEqual(rising);
    expect(empty).toEqual(rising);
    expect(rising.noSetups).toEqual({});
  });

  it('con el filtro encendido y la tendencia a favor da lo mismo que apagado (el filtro solo saca operaciones, no cambia las que quedan)', () => {
    const on = runBacktest(
      { [SYMBOL]: symbolDataFrom1h(SYMBOL, bars, [], dailyCandles(SYMBOL, T0 - 60 * DAY, flat.map((c, i) => (i >= 65 ? 105 : c)))) },
      specFor(bars, { configs: { grid: defaultGridConfig, dca: { ...legacy, dailyTrendFilter: true }, risk: defaultRiskConfig } }),
    );
    const off = withDaily(flat);
    expect(on).toEqual(off);
  });

  it('el plan usa 2 a 5 órdenes con el stop de la regla (sin alejarlo a 3%)', () => {
    const result = withDaily(flat);
    expect(result.planStats.dcaAtMin + Object.entries(result.planStats.dcaOrderCountHistogram).filter(([n]) => Number(n) > 2).length).toBeGreaterThan(0);
    expect(Object.keys(result.planStats.dcaOrderCountHistogram).every((n) => Number(n) >= 2 && Number(n) <= 5)).toBe(true);
  });
});
