// Prueba el estudio del backtest (TB-16, parte 7): la meseta (`choosePlateau`), el corte 70/30 (`splitPeriod`), los costos (`costsOf`),
// la corrida suelta (`runSingle`) y el estudio completo (`runStudy`: corridas de optimización, validación única con costos ×2, escalera,
// aprobación). Los datos son velas sintéticas armadas a mano (tests/helpers/backtest-scenarios.ts); sin red ni base ni reloj.
import { describe, expect, it } from 'vitest';
import { cycleBars, symbolDataFrom1h, T0, type Cycle } from '../../tests/helpers/backtest-scenarios.js';
import { defaultBacktestConfig, parseBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig, parseGridConfig } from '../config/grid.js';
import { defaultRiskConfig, parseRiskConfig } from '../config/risk.js';
import type { BacktestData } from './data.js';
import { choosePlateau, costsOf, runSingle, runStudy, splitPeriod, type StudyConfigs, type StudyRequest } from './study.js';

const DAY = 86_400_000;
const SYMBOL = 'SOLUSDT';

function rows(spec: readonly [value: number, n: number, expectancyUsdt: number][]): { value: number; n: number; expectancyUsdt: number }[] {
  return spec.map(([value, n, expectancyUsdt]) => ({ value, n, expectancyUsdt }));
}

describe('choosePlateau', () => {
  it('prefiere un valor con buenos vecinos antes que un pico aislado', () => {
    // Puntajes a mano (promedio con los vecinos): 0, 3.33, 3.33, 3.33, 1.33, 2.67, 4, 2.67, 2. El pico de 10 (valor 3) saca 3.33; el valor 7 saca 4.
    const choice = choosePlateau(
      rows([[1, 40, 0], [2, 40, 0], [3, 40, 10], [4, 40, 0], [5, 40, 0], [6, 40, 4], [7, 40, 4], [8, 40, 4], [9, 40, 0]]),
      3,
      30,
    );
    expect(choice.chosen).toBe(7);
    expect(choice.lowSample).toBe(false);
    expect(choice.scores).toHaveLength(9);
    expect(choice.scores[2]).toBeCloseTo(10 / 3, 9);
    expect(choice.scores[6]).toBeCloseTo(4, 9);
  });

  it('calcula el puntaje de los extremos con un solo vecino y devuelve los puntajes en el orden de entrada', () => {
    const first = choosePlateau(rows([[1, 40, 10], [2, 40, 10], [3, 40, 0], [4, 40, 0], [5, 40, 0]]), 3, 30);
    expect(first.scores[0]).toBeCloseTo(10, 9);
    expect(first.scores[1]).toBeCloseTo(20 / 3, 9);
    expect(first.scores[4]).toBeCloseTo(0, 9);
    expect(first.chosen).toBe(1);
    const last = choosePlateau(rows([[1, 40, 0], [2, 40, 0], [3, 40, 0], [4, 40, 10], [5, 40, 10]]), 3, 30);
    expect(last.scores[4]).toBeCloseTo(10, 9);
    expect(last.chosen).toBe(5);
  });

  it('con una sola fila, el puntaje es su propia expectativa', () => {
    const choice = choosePlateau(rows([[5, 40, -0.2]]), 5, 30);
    expect(choice.scores).toEqual([-0.2]);
    expect(choice.chosen).toBe(5);
    expect(choice.lowSample).toBe(false);
  });

  it('no deja ganar a un valor con menos de 30 operaciones aunque tenga el mejor puntaje', () => {
    const choice = choosePlateau(rows([[1, 40, 0], [2, 40, 10], [3, 5, 10]]), 1, 30);
    expect(choice.scores[2]).toBeCloseTo(10, 9);
    expect(choice.chosen).toBe(2);
    expect(choice.lowSample).toBe(false);
  });

  it('cuenta como elegible el valor con justo 30 operaciones y no el de 29', () => {
    expect(choosePlateau(rows([[1, 29, 0], [2, 30, 5]]), 1, 30).chosen).toBe(2);
    expect(choosePlateau(rows([[1, 30, 0], [2, 29, 5]]), 2, 30)).toMatchObject({ chosen: 1, lowSample: false });
  });

  it('con todos por debajo de 30 operaciones marca lowSample y deja el valor por defecto', () => {
    const choice = choosePlateau(rows([[1, 10, 9], [2, 29, 1], [3, 0, 0]]), 3, 30);
    expect(choice).toMatchObject({ chosen: 3, lowSample: true });
    expect(choice.scores).toHaveLength(3);
  });

  it('sin filas queda el valor por defecto con lowSample', () => {
    expect(choosePlateau([], 40, 30)).toEqual({ scores: [], chosen: 40, lowSample: true });
  });

  it('desempata con el valor por defecto', () => {
    const tied = rows([[1, 40, 4], [2, 40, 4], [3, 40, 4]]);
    expect(choosePlateau(tied, 2, 30).chosen).toBe(2);
    expect(choosePlateau(tied, 3, 30).chosen).toBe(3);
    // Empate solo entre los valores 2 y 3 (puntaje 10/3 cada uno).
    const partial = rows([[1, 40, 0], [2, 40, 5], [3, 40, 5], [4, 40, 0]]);
    expect(choosePlateau(partial, 3, 30).chosen).toBe(3);
  });

  it('sin el valor por defecto entre los empatados, gana el primero empatado', () => {
    const partial = rows([[1, 40, 0], [2, 40, 5], [3, 40, 5], [4, 40, 0]]);
    expect(choosePlateau(partial, 99, 30).chosen).toBe(2);
    expect(choosePlateau(partial, 1, 30).chosen).toBe(2);
  });

  it('elige el menos malo cuando todas las expectativas son negativas', () => {
    const choice = choosePlateau(rows([[1, 40, -3], [2, 40, -1], [3, 40, -1], [4, 40, -3]]), 1, 30);
    expect(choice.chosen).toBe(2);
  });
});

describe('splitPeriod', () => {
  it('corta 70/30 a las 00:00 UTC con tramos contiguos', () => {
    const period = { from: Date.UTC(2024, 0, 1), to: Date.UTC(2024, 0, 11) };
    const { optimization, validation } = splitPeriod(period, 0.7);
    expect(optimization).toEqual({ from: Date.UTC(2024, 0, 1), to: Date.UTC(2024, 0, 8) });
    expect(validation).toEqual({ from: Date.UTC(2024, 0, 8), to: Date.UTC(2024, 0, 11) });
  });

  it('redondea el corte hacia abajo a la medianoche UTC', () => {
    // 70% de 10 días y 4 h = 7 días y 2 h 48 min -> 8 de enero 02:48: baja al 8 a las 00:00.
    const { optimization, validation } = splitPeriod({ from: Date.UTC(2024, 0, 1), to: Date.UTC(2024, 0, 11, 4) }, 0.7);
    expect(optimization.to).toBe(Date.UTC(2024, 0, 8));
    expect(validation.from).toBe(Date.UTC(2024, 0, 8));
    expect(validation.to).toBe(Date.UTC(2024, 0, 11, 4));
    expect(optimization.to % DAY).toBe(0);
  });

  it('no deja un período que empieza a mitad de día sin su inicio original', () => {
    const from = Date.UTC(2024, 0, 1, 6);
    const { optimization, validation } = splitPeriod({ from, to: Date.UTC(2024, 0, 11, 6) }, 0.7);
    expect(optimization.from).toBe(from);
    expect(optimization.to).toBe(Date.UTC(2024, 0, 8));
    expect(validation.to).toBe(Date.UTC(2024, 0, 11, 6));
  });

  it('con otra fracción corta donde corresponde', () => {
    const { optimization } = splitPeriod({ from: Date.UTC(2024, 0, 1), to: Date.UTC(2024, 0, 11) }, 0.5);
    expect(optimization.to).toBe(Date.UTC(2024, 0, 6));
  });

  it('lanza RangeError si el período es demasiado corto', () => {
    expect(() => splitPeriod({ from: T0, to: T0 + DAY }, 0.7)).toThrow(RangeError);
    expect(() => splitPeriod({ from: T0, to: T0 + 1000 }, 0.7)).toThrow(RangeError);
    // 1 día y 8 h: el corte cae a las 00:00 de ese mismo día: la optimización queda vacía.
    expect(() => splitPeriod({ from: T0, to: T0 + DAY + 8 * 3_600_000 }, 0.5)).toThrow(RangeError);
  });

  it('con dos días justos sí parte, un día para cada tramo', () => {
    const { optimization, validation } = splitPeriod({ from: T0, to: T0 + 2 * DAY }, 0.5);
    expect(optimization).toEqual({ from: T0, to: T0 + DAY });
    expect(validation).toEqual({ from: T0 + DAY, to: T0 + 2 * DAY });
  });

  it('lanza RangeError si la validación queda en menos de un día', () => {
    // Desde las 00:00 hasta el día 2 a las 12:00: el corte cae a las 00:00 del día 2 y la validación dura 12 h.
    expect(() => splitPeriod({ from: T0, to: T0 + DAY + 12 * 3_600_000 }, 0.7)).toThrow(RangeError);
  });
});

describe('costsOf', () => {
  it('toma la comisión maker del Grid y la taker y el deslizamiento de risk', () => {
    const grid = parseGridConfig({ makerFeeRate: 0.0001 });
    const risk = parseRiskConfig({ takerFeeRate: 0.0004, slippageRate: 0.0003 });
    expect(costsOf({ grid, risk })).toEqual({ makerFeeRate: 0.0001, takerFeeRate: 0.0004, slippageRate: 0.0003 });
  });
});

// --- Escenario sintético: 40 ciclos de 39 velas de 1h (65 días) con una operación de DCA cada ciclo, 1 de cada 3 termina en el stop. ---

function cyclesFor(count: number, tailFrom = Number.POSITIVE_INFINITY): Cycle[] {
  return Array.from({ length: count }, (_, i) => ({
    trend: 30,
    pullback: 6,
    after: i >= tailFrom ? 'stop' : i % 3 === 2 ? 'stop' : 'tp',
    wick: i >= tailFrom ? 8 : undefined,
  }));
}

function dataFor(cycles: readonly Cycle[]): { data: BacktestData; days: number } {
  const bars = cycleBars(cycles);
  return { data: { [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) }, days: Math.floor(bars.length / 24) };
}

const baseConfigs: StudyConfigs = { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig, backtest: defaultBacktestConfig };
const requestFor = (days: number, strategies: StudyRequest['strategies'] = ['dca', 'grid']): StudyRequest => ({
  strategies,
  symbols: [SYMBOL],
  from: T0,
  to: T0 + days * DAY,
});

const scenario = dataFor(cyclesFor(40));
const request = requestFor(scenario.days);

describe('runSingle', () => {
  it('corre una sola vez sobre el período con la configuración dada y devuelve operaciones de la estrategia pedida', () => {
    const configs = { ...baseConfigs, dca: { ...defaultDcaConfig, takeProfitPct: 0.02 } };
    const run = runSingle(scenario.data, requestFor(scenario.days, ['dca']), configs, 'fixed');
    expect(run.period).toEqual({ from: T0, to: T0 + scenario.days * DAY });
    expect(run.capitalMode).toBe('fixed');
    expect(run.params).toMatchObject({ strategies: ['dca'], symbols: [SYMBOL], dcaTakeProfitPct: 0.02, gridRangeCandles: 40 });
    expect(run.trades.length).toBeGreaterThan(0);
    expect(run.trades.every((t) => t.strategy === 'dca')).toBe(true);
    expect(run.metrics.all.n).toBe(run.trades.length);
    expect(run.metrics.byStrategy['dca']?.n).toBe(run.trades.length);
    expect(run.ladderStages).toBeNull();
    expect(run.equity.length).toBeGreaterThan(0);
  });

  it('en modo escalera trae las etapas', () => {
    const run = runSingle(scenario.data, requestFor(scenario.days, ['dca']), baseConfigs, 'ladder');
    expect(run.capitalMode).toBe('ladder');
    expect(run.ladderStages).not.toBeNull();
    expect(run.ladderStages?.[0]).toMatchObject({ stage: 1, startCapital: 50 });
  });

  it('da el mismo resultado dos veces', () => {
    const a = runSingle(scenario.data, request, baseConfigs, 'fixed');
    const b = runSingle(scenario.data, request, baseConfigs, 'fixed');
    expect(b).toEqual(a);
  });

  it('stoppedAllFilled cuenta un cierre en el stop con todas las órdenes llenas y no las que salen en el take profit', () => {
    const cycles: Cycle[] = Array.from({ length: 10 }, () => ({ trend: 30, pullback: 6, after: 'stop' }));
    const bars = cycleBars(cycles);
    const days = Math.floor(bars.length / 24);
    const req = requestFor(days, ['dca']);
    const normal = runSingle({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) }, req, baseConfigs, 'fixed');
    expect(normal.dcaDetail.stoppedAllFilled).toBe(0);
    expect(normal.dcaDetail.byExitReason['take_profit']).toBeGreaterThan(0);
    // El precio se desploma de golpe desde la vela donde cerró la primera operación: la siguiente cae al stop con todo lleno.
    const stopBar = (normal.trades[0]?.closedAt ?? 0) - 3_600_000;
    const crashed = bars.map((b) => (b.openTime < stopBar ? b : { ...b, open: b.open * 0.3, high: b.high * 0.3, low: b.low * 0.3, close: b.close * 0.3 }));
    const run = runSingle({ [SYMBOL]: symbolDataFrom1h(SYMBOL, crashed) }, req, baseConfigs, 'fixed');
    expect(run.dcaDetail.byExitReason['stop']).toBe(1);
    expect(run.dcaDetail.stoppedAllFilled).toBe(1);
  });

  it('corre también con los costos de estrés y los devuelve en costsX2: mismas operaciones, más comisiones y menos expectativa', () => {
    const run = runSingle(scenario.data, requestFor(scenario.days, ['dca']), baseConfigs, 'fixed');
    expect(run.costsX2.params).toEqual(run.params);
    expect(run.costsX2.metrics.all.n).toBeGreaterThan(0);
    expect(run.costsX2.metrics.all.feesUsdt).toBeGreaterThan(run.metrics.all.feesUsdt);
    expect(run.costsX2.metrics.all.expectancyUsdt).toBeLessThan(run.metrics.all.expectancyUsdt);
    expect(run.costsX2.metrics.all.expectancyR).toBeLessThan(run.metrics.all.expectancyR);
  });

  it('el multiplicador de estrés sale de la configuración (×3 cobra más comisiones que ×2)', () => {
    const req = requestFor(scenario.days, ['dca']);
    const x2 = runSingle(scenario.data, req, baseConfigs, 'fixed');
    const x3 = runSingle(scenario.data, req, { ...baseConfigs, backtest: { ...baseConfigs.backtest, stressCostMultiplier: 3 } }, 'fixed');
    expect(x3.costsX2.metrics.all.feesUsdt).toBeGreaterThan(x2.costsX2.metrics.all.feesUsdt);
    expect(x3.metrics.all).toEqual(x2.metrics.all);
  });

  it('el resumen trae los sin setup por la tendencia diaria (vacío si la tendencia acompaña)', () => {
    const run = runSingle(scenario.data, requestFor(scenario.days, ['dca']), baseConfigs, 'fixed');
    expect(run.noSetups).toEqual({});
  });

  it('falla si falta el dato de un par', () => {
    expect(() => runSingle(scenario.data, { ...request, symbols: ['ETHUSDT'] }, baseConfigs, 'fixed')).toThrow();
  });
});

describe('runStudy: corridas', () => {
  const study = runStudy(scenario.data, request, baseConfigs);
  const split = splitPeriod({ from: request.from, to: request.to }, 0.7);

  it('parte el período 70/30 y lo informa', () => {
    expect(study.split).toEqual(split);
    expect(study.split.optimization.to).toBe(study.split.validation.from);
    expect(study.split.optimization.to % DAY).toBe(0);
  });

  it('corre 4 valores de take profit del DCA y 3 rangos del Grid, en el orden de los candidatos', () => {
    expect(study.optimization.dca.map((r) => r.value)).toEqual([0.01, 0.015, 0.02, 0.03]);
    expect(study.optimization.grid.map((r) => r.value)).toEqual([30, 40, 50]);
  });

  it('cada corrida de la optimización usa solo su estrategia, el tramo de optimización y su valor', () => {
    for (const row of study.optimization.dca) {
      const alone = runSingle(
        scenario.data,
        { ...request, strategies: ['dca'], from: split.optimization.from, to: split.optimization.to },
        { ...baseConfigs, dca: { ...defaultDcaConfig, takeProfitPct: row.value } },
        'fixed',
      );
      expect(row.metrics).toEqual(alone.metrics.all);
    }
    for (const row of study.optimization.grid) {
      const alone = runSingle(
        scenario.data,
        { ...request, strategies: ['grid'], from: split.optimization.from, to: split.optimization.to },
        { ...baseConfigs, grid: { ...defaultGridConfig, rangeCandles: row.value } },
        'fixed',
      );
      expect(row.metrics).toEqual(alone.metrics.all);
    }
  });

  it('el puntaje de meseta y la marca de elegible de cada fila coinciden con la regla', () => {
    const scores = study.optimization.dca.map((r) => r.plateauScore);
    const e = study.optimization.dca.map((r) => r.metrics.expectancyUsdt);
    expect(scores[0]).toBeCloseTo(((e[0] ?? 0) + (e[1] ?? 0)) / 2, 9);
    expect(scores[1]).toBeCloseTo(((e[0] ?? 0) + (e[1] ?? 0) + (e[2] ?? 0)) / 3, 9);
    for (const row of study.optimization.dca) expect(row.eligible).toBe(row.metrics.n >= 30);
  });

  it('con pocas operaciones queda el valor por defecto y se marca lowSample', () => {
    expect(study.optimization.dca.every((r) => !r.eligible)).toBe(true);
    expect(study.optimization.chosen).toEqual({ dca: 0.015, grid: 40, lowSample: { dca: true, grid: true } });
  });

  it('con operaciones suficientes elige el valor por la meseta, que sale de la lista de candidatos', () => {
    const lenient = { ...baseConfigs, backtest: parseBacktestConfig({ minTradesForSignificance: 1, minTradesForApproval: 1 }) };
    const result = runStudy(scenario.data, request, lenient);
    expect(result.optimization.chosen.lowSample).toEqual({ dca: false, grid: false });
    expect(lenient.backtest.dcaTakeProfitCandidates).toContain(result.optimization.chosen.dca);
    expect(lenient.backtest.gridRangeCandidates).toContain(result.optimization.chosen.grid);
    const best = Math.max(...result.optimization.dca.filter((r) => r.eligible).map((r) => r.plateauScore));
    const chosenRow = result.optimization.dca.find((r) => r.value === result.optimization.chosen.dca);
    expect(chosenRow?.plateauScore).toBeCloseTo(best, 9);
  });

  it('valida una sola vez por estrategia, con los valores elegidos y solo en el tramo de validación', () => {
    for (const strategy of ['dca', 'grid'] as const) {
      const pair = study.validation[strategy];
      expect(pair).toBeDefined();
      for (const run of [pair?.base, pair?.costsX2]) {
        expect(run?.period).toEqual(split.validation);
        expect(run?.capitalMode).toBe('fixed');
        expect(run?.params.strategies).toEqual([strategy]);
        expect(run?.params.dcaTakeProfitPct).toBe(study.optimization.chosen.dca);
        expect(run?.params.gridRangeCandles).toBe(study.optimization.chosen.grid);
        expect(run?.trades.every((t) => t.strategy === strategy && t.openedAt >= split.validation.from && t.closedAt <= split.validation.to)).toBe(true);
      }
    }
    expect(study.validation.dca?.base.trades.length).toBeGreaterThan(0);
  });

  it('con costos ×2 cambian solo los costos: mismas configuraciones y mismas señales', () => {
    const pair = study.validation.dca;
    expect(pair?.costsX2.signals.emitted).toBe(pair?.base.signals.emitted);
    expect(pair?.costsX2.trades.map((t) => t.openedAt)).toEqual(pair?.base.trades.map((t) => t.openedAt));
    expect(pair?.costsX2.trades.map((t) => t.exitReason)).toEqual(pair?.base.trades.map((t) => t.exitReason));
    expect(pair?.costsX2.metrics.all.feesUsdt).toBeGreaterThan(pair?.base.metrics.all.feesUsdt ?? Number.POSITIVE_INFINITY);
    expect(pair?.costsX2.metrics.all.expectancyUsdt).toBeLessThan(pair?.base.metrics.all.expectancyUsdt ?? Number.NEGATIVE_INFINITY);
  });

  it('las señales de la validación combinada incluyen las dos estrategias', () => {
    const combined = study.validation.combined;
    expect(combined?.params.strategies).toEqual(['dca', 'grid']);
    expect(combined?.period).toEqual(split.validation);
    expect(combined?.metrics.all.n).toBeGreaterThan(0);
    const strategies = new Set(combined?.trades.map((t) => t.strategy));
    expect(strategies.has('dca')).toBe(true);
  });

  it('corre la escalera sobre todo el período con las dos estrategias', () => {
    expect(study.ladder.period).toEqual({ from: request.from, to: request.to });
    expect(study.ladder.capitalMode).toBe('ladder');
    expect(study.ladder.params.strategies).toEqual(['dca', 'grid']);
    expect(study.ladder.ladderStages?.length).toBeGreaterThan(0);
  });

  it('la optimización no ve el tramo de validación: cambiar solo las velas posteriores al corte no cambia sus filas', () => {
    // Los ciclos 0 a 31 (hasta la vela 1248) son iguales; el corte cae en la vela 1080. Del ciclo 32 en adelante todo termina en stop.
    const changed = dataFor(cyclesFor(40, 32));
    expect(changed.days).toBe(scenario.days);
    const other = runStudy(changed.data, request, baseConfigs);
    expect(other.optimization.dca).toEqual(study.optimization.dca);
    expect(other.optimization.grid).toEqual(study.optimization.grid);
    expect(other.validation.dca?.base.metrics.all).not.toEqual(study.validation.dca?.base.metrics.all);
  });

  it('da el mismo resultado dos veces', () => {
    expect(runStudy(scenario.data, request, baseConfigs)).toEqual(study);
  });
});

describe('runStudy: una sola estrategia', () => {
  it('con solo DCA no aparece nada del Grid', () => {
    const result = runStudy(scenario.data, requestFor(scenario.days, ['dca']), baseConfigs);
    expect(result.optimization.grid).toEqual([]);
    expect(result.optimization.chosen.grid).toBeNull();
    expect(result.optimization.dca).toHaveLength(4);
    expect(result.validation.grid).toBeUndefined();
    expect(result.validation.combined).toBeUndefined();
    expect(result.validation.dca).toBeDefined();
    expect(result.approval.grid).toBeUndefined();
    expect(result.approval.dca).toBeDefined();
    expect(result.ladder.params.strategies).toEqual(['dca']);
    expect(result.ladder.trades.every((t) => t.strategy === 'dca')).toBe(true);
  });

  it('con solo Grid no aparece nada del DCA', () => {
    const result = runStudy(scenario.data, requestFor(scenario.days, ['grid']), baseConfigs);
    expect(result.optimization.dca).toEqual([]);
    expect(result.optimization.chosen.dca).toBeNull();
    expect(result.optimization.grid).toHaveLength(3);
    expect(result.validation.dca).toBeUndefined();
    expect(result.validation.combined).toBeUndefined();
    expect(result.approval.dca).toBeUndefined();
    expect(result.approval.grid).toBeDefined();
  });
});

describe('runStudy: errores', () => {
  it('lanza RangeError si el período es demasiado corto para el corte', () => {
    expect(() => runStudy(scenario.data, { ...request, to: T0 + DAY }, baseConfigs)).toThrow(RangeError);
  });

  it('falla si falta el dato de un par', () => {
    expect(() => runStudy(scenario.data, { ...request, symbols: ['ETHUSDT'] }, baseConfigs)).toThrow();
  });
});

describe('runStudy: aprobación', () => {
  const lenient = parseBacktestConfig({ minTradesForSignificance: 1, minTradesForApproval: 1, maxDrawdownForApproval: 1 });
  const dcaRequest = requestFor(scenario.days, ['dca']);

  it('aprueba con expectativa positiva en validación, drawdown bajo el tope y operaciones suficientes', () => {
    const result = runStudy(scenario.data, dcaRequest, { ...baseConfigs, backtest: lenient });
    const val = result.validation.dca?.base.metrics.all;
    expect(val?.expectancyUsdt).toBeGreaterThan(0);
    expect(result.approval.dca).toMatchObject({ expectancyPositive: true, drawdownBelowMax: true, minTrades: true, pass: true });
  });

  it('suma las operaciones de la optimización (valor elegido) y de la validación', () => {
    const result = runStudy(scenario.data, dcaRequest, { ...baseConfigs, backtest: lenient });
    const chosen = result.optimization.dca.find((r) => r.value === result.optimization.chosen.dca);
    expect(chosen).toBeDefined();
    expect(result.approval.dca?.trades).toBe((chosen?.metrics.n ?? -1) + (result.validation.dca?.base.metrics.all.n ?? -1));
    expect(result.approval.dca?.trades).toBeGreaterThan(0);
  });

  it('no aprueba con menos operaciones que el mínimo, aunque lo demás cumpla', () => {
    const result = runStudy(scenario.data, dcaRequest, { ...baseConfigs, backtest: parseBacktestConfig({ ...lenient, minTradesForApproval: 100 }) });
    expect(result.approval.dca).toMatchObject({ expectancyPositive: true, drawdownBelowMax: true, minTrades: false, pass: false });
    expect(result.approval.dca?.trades).toBeLessThan(100);
  });

  it('con justo el mínimo de operaciones sí cumple esa condición', () => {
    const first = runStudy(scenario.data, dcaRequest, { ...baseConfigs, backtest: lenient });
    const trades = first.approval.dca?.trades ?? 0;
    const exact = runStudy(scenario.data, dcaRequest, { ...baseConfigs, backtest: parseBacktestConfig({ ...lenient, minTradesForApproval: trades }) });
    expect(exact.approval.dca?.minTrades).toBe(true);
    const over = runStudy(scenario.data, dcaRequest, { ...baseConfigs, backtest: parseBacktestConfig({ ...lenient, minTradesForApproval: trades + 1 }) });
    expect(over.approval.dca?.minTrades).toBe(false);
  });

  it('con el drawdown justo en el tope no aprueba; apenas por encima sí', () => {
    const first = runStudy(scenario.data, dcaRequest, { ...baseConfigs, backtest: lenient });
    const chosen = first.optimization.dca.find((r) => r.value === first.optimization.chosen.dca);
    const worst = Math.max(chosen?.metrics.maxDrawdownPct ?? 0, first.validation.dca?.base.metrics.all.maxDrawdownPct ?? 0);
    expect(worst).toBeGreaterThan(0);
    expect(worst).toBeLessThan(1);
    const atLimit = runStudy(scenario.data, dcaRequest, { ...baseConfigs, backtest: parseBacktestConfig({ ...lenient, maxDrawdownForApproval: worst }) });
    expect(atLimit.approval.dca).toMatchObject({ drawdownBelowMax: false, pass: false });
    const above = runStudy(scenario.data, dcaRequest, { ...baseConfigs, backtest: parseBacktestConfig({ ...lenient, maxDrawdownForApproval: Math.min(1, worst + 0.0001) }) });
    expect(above.approval.dca?.drawdownBelowMax).toBe(true);
  });

  it('no aprueba una estrategia con expectativa no positiva en la validación', () => {
    const result = runStudy(scenario.data, requestFor(scenario.days, ['grid']), { ...baseConfigs, backtest: lenient });
    const val = result.validation.grid?.base.metrics.all;
    expect(val?.expectancyUsdt).toBeLessThanOrEqual(0);
    expect(result.approval.grid).toMatchObject({ expectancyPositive: false, pass: false });
  });
});
