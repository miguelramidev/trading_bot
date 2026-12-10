// Prueba el estudio del backtest (TB-16, parte 7): la meseta (`choosePlateau`), el corte 70/30 (`splitPeriod`), los costos (`costsOf`),
// la corrida suelta (`runSingle`) y el estudio completo (`runStudy`: corridas de optimización, validación única con costos ×2, escalera,
// aprobación). Los datos son velas sintéticas armadas a mano (tests/helpers/backtest-scenarios.ts); sin red ni base ni reloj.
import { describe, expect, it, vi } from 'vitest';
import { cycleBars, symbolDataFrom1h, T0, type Cycle } from '../../tests/helpers/backtest-scenarios.js';
import { computeMetrics } from '../metrics/index.js';
import { defaultBacktestConfig, parseBacktestConfig } from '../config/backtest.js';
import { defaultBreakoutConfig as breakoutDefaults } from '../config/breakout.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig, parseGridConfig } from '../config/grid.js';
import { defaultRiskConfig, parseRiskConfig } from '../config/risk.js';
import type { BacktestData } from './data.js';
import type { BacktestTrade } from './engine.js';
import { choosePlateau, costsOf, runSingle, runStudy, splitPeriod, type StudyConfigs, type StudyRequest } from './study.js';
import { runBacktest } from './engine.js';
import { countVariants, variantRecordOf } from './variants.js';

/** El breakout viene archivado y en 1d (TB-34); estas pruebas parten de la variante 4h habilitada. */
const defaultBreakoutConfig = { ...breakoutDefaults, enabled: true, timeframe: '4h' as const };

const DAY = 86_400_000;
const SYMBOL = 'SOLUSDT';

function rows(spec: readonly [value: number, n: number, expectancyUsdt: number][]): { value: number; n: number; expectancyUsdt: number }[] {
  return spec.map(([value, n, expectancyUsdt]) => ({ value, n, expectancyUsdt }));
}

// Envuelve el motor para contar sus corridas sin cambiar lo que hace.
vi.mock('./engine.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./engine.js')>();
  return { ...original, runBacktest: vi.fn(original.runBacktest) };
});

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

const baseConfigs: StudyConfigs = { grid: defaultGridConfig, dca: defaultDcaConfig, breakout: defaultBreakoutConfig, risk: defaultRiskConfig, backtest: defaultBacktestConfig };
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

describe('runStudy: breakout (TB-34)', () => {
  const breakoutRequest = requestFor(scenario.days, ['breakout']);
  const lenient = { ...baseConfigs, backtest: parseBacktestConfig({ minTradesForSignificance: 1, minTradesForApproval: 1, maxDrawdownForApproval: 1 }) };
  const result = runStudy(scenario.data, breakoutRequest, lenient);
  const split = splitPeriod({ from: breakoutRequest.from, to: breakoutRequest.to }, 0.7);

  it('sin candidatos: una sola corrida en el tramo de optimización con la temporalidad de la config, y no aparece nada de DCA ni Grid', () => {
    expect(result.optimization.breakout?.timeframe).toBe('4h');
    expect(result.optimization.breakout?.run.period).toEqual(split.optimization);
    expect(result.optimization.breakout?.run.params.strategies).toEqual(['breakout']);
    expect(result.optimization.breakout?.run.metrics.all.n).toBeGreaterThan(0);
    expect(result.optimization.dca).toEqual([]);
    expect(result.optimization.grid).toEqual([]);
    expect(result.validation.dca).toBeUndefined();
    expect(result.validation.combined).toBeUndefined();
    expect(result.approval.dca).toBeUndefined();
  });

  it('valida con costos normales y x2 en el tramo de validación, con más comisiones en x2', () => {
    const pair = result.validation.breakout;
    expect(pair?.base.period).toEqual(split.validation);
    expect(pair?.costsX2.period).toEqual(split.validation);
    expect(pair?.base.trades.every((t) => t.strategy === 'breakout')).toBe(true);
    expect(pair?.costsX2.metrics.all.feesUsdt).toBeGreaterThan(pair?.base.metrics.all.feesUsdt ?? Number.POSITIVE_INFINITY);
  });

  it('la aprobación suma las operaciones de los dos tramos y aplica los criterios de siempre', () => {
    const approval = result.approval.breakout;
    const optimizationN = result.optimization.breakout?.run.metrics.all.n ?? 0;
    const validationN = result.validation.breakout?.base.metrics.all.n ?? 0;
    expect(approval?.trades).toBe(optimizationN + validationN);
    expect(approval?.expectancyPositive).toBe((result.validation.breakout?.base.metrics.all.expectancyUsdt ?? 0) > 0);
    expect(approval?.minTrades).toBe(true);
    expect(runStudy(scenario.data, breakoutRequest, baseConfigs).approval.breakout?.minTrades).toBe(false);
  });

  it('el detalle cuenta las salidas, las pérdidas mayores que 1R y las órdenes límite', () => {
    const run = result.validation.breakout?.base;
    const detail = run?.breakoutDetail;
    expect(Object.values(detail?.byExitReason ?? {}).reduce((a, b) => a + b, 0)).toBe(run?.trades.length);
    expect(detail?.orders).toEqual(run?.dataNotes.breakoutOrders);
    expect(detail?.orders.placed).toBeGreaterThanOrEqual(detail?.orders.filled ?? Number.POSITIVE_INFINITY);
    expect(result.ladder.breakoutDetail).toBeDefined();
  });

  it('la corrida suelta con breakout trae el detalle y los costos x2; sin breakout no hay detalle', () => {
    const single = runSingle(scenario.data, breakoutRequest, baseConfigs, 'fixed');
    expect(single.breakoutDetail?.orders.placed).toBeGreaterThan(0);
    expect(single.costsX2.breakoutDetail).toBeDefined();
    expect(runSingle(scenario.data, requestFor(scenario.days, ['dca']), baseConfigs, 'fixed').breakoutDetail).toBeUndefined();
  });

  it('con DCA y breakout suma la corrida combinada de la validación y la escalera con las dos', () => {
    const both = runStudy(scenario.data, requestFor(scenario.days, ['dca', 'breakout']), baseConfigs);
    expect(both.validation.combined?.params.strategies).toEqual(['dca', 'breakout']);
    expect(both.ladder.params.strategies).toEqual(['dca', 'breakout']);
    expect(both.optimization.dca).toHaveLength(4);
    expect(both.approval.dca).toBeDefined();
    expect(both.approval.breakout).toBeDefined();
  });

  it('la temporalidad sale de la config: con 1d la fila lo dice', () => {
    const daily = runStudy(scenario.data, breakoutRequest, { ...baseConfigs, breakout: { ...defaultBreakoutConfig, timeframe: '1d' } });
    expect(daily.optimization.breakout?.timeframe).toBe('1d');
  });

  it('el DCA da lo mismo con el breakout en la config o sin pedirlo', () => {
    const alone = runStudy(scenario.data, requestFor(scenario.days, ['dca']), baseConfigs);
    expect(alone.validation.dca).toEqual(runStudy(scenario.data, requestFor(scenario.days, ['dca']), { ...baseConfigs, breakout: { ...defaultBreakoutConfig, timeframe: '1d' } }).validation.dca);
    expect(alone.optimization.breakout).toBeUndefined();
    expect(alone.validation.breakout).toBeUndefined();
  });
});

// --- Breakout en el estudio: 1d con operaciones, estrategias combinadas, órdenes canceladas y aprobación con muchas operaciones (TB-34, parte 2) ---

/** Velas de 1h de `cycles` con las de 1d armadas de ellas (así el precio de la entrada diaria es el mismo que ve el 1h) y 40 días de subida antes de `T0`. */
function dailyScenario(cycles: readonly Cycle[]): { data: BacktestData; days: number } {
  const bars = cycleBars(cycles);
  const days = Math.floor(bars.length / 24);
  const pre = 40;
  const candle = (openTime: number, open: number, high: number, low: number, close: number) => ({
    symbol: SYMBOL, interval: '1d' as const, openTime, closeTime: openTime + DAY - 1, open, high, low, close, volume: 1, quoteVolume: 1, trades: 1,
  });
  const history = Array.from({ length: pre }, (_, i) => {
    const level = 100 - (pre - i) * 0.5;
    return candle(T0 - (pre - i) * DAY, level, level + 0.1, level - 0.1, level);
  });
  const aggregated = Array.from({ length: days }, (_, d) => {
    const day = bars.slice(d * 24, d * 24 + 24);
    return candle(T0 + d * DAY, day[0]?.open ?? 0, Math.max(...day.map((b) => b.high)), Math.min(...day.map((b) => b.low)), day[23]?.close ?? 0);
  });
  return { data: { [SYMBOL]: symbolDataFrom1h(SYMBOL, bars, [], [...history, ...aggregated]) }, days };
}

const DAILY_BREAKOUT = { ...defaultBreakoutConfig, timeframe: '1d' as const, channelCandles: 5, atrWarmupCandles: 14 };
const sum = (values: Iterable<number>): number => [...values].reduce((a, b) => a + b, 0);

/** Cada orden límite puesta termina llena, vencida o cancelada porque la vela abrió en el stop: nada se pierde ni se cuenta dos veces. */
function expectOrdersBalanced(run: { breakoutDetail?: { orders: { placed: number; filled: number; expired: number; cancelledGap: number } } }): void {
  const orders = run.breakoutDetail?.orders;
  expect(orders).toBeDefined();
  expect(orders?.placed).toBe((orders?.filled ?? -1) + (orders?.expired ?? -1) + (orders?.cancelledGap ?? -1));
}

describe('runStudy: breakout en 1d con operaciones (TB-34)', () => {
  const daily = dailyScenario(cyclesFor(40));
  const configs = { ...baseConfigs, breakout: DAILY_BREAKOUT };
  const result = runStudy(daily.data, requestFor(daily.days, ['breakout']), configs);
  const split = splitPeriod({ from: T0, to: T0 + daily.days * DAY }, 0.7);

  it('hay operaciones de breakout en los dos tramos y la fila dice 1d', () => {
    expect(result.optimization.breakout?.timeframe).toBe('1d');
    expect(result.optimization.breakout?.run.period).toEqual(split.optimization);
    expect(result.optimization.breakout?.run.metrics.all.n).toBeGreaterThan(0);
    expect(result.validation.breakout?.base.metrics.all.n).toBeGreaterThan(0);
    expect(result.validation.breakout?.base.period).toEqual(split.validation);
    for (const trade of result.validation.breakout?.base.trades ?? []) {
      expect(trade.strategy).toBe('breakout');
      expect(trade.openedAt).toBeGreaterThanOrEqual(split.validation.from);
      expect(trade.closedAt).toBeLessThanOrEqual(split.validation.to);
    }
  });

  it('la optimización no ve el tramo de validación', () => {
    for (const trade of result.optimization.breakout?.run.trades ?? []) expect(trade.closedAt).toBeLessThanOrEqual(split.optimization.to);
  });

  it('el detalle cuenta cada operación una vez por motivo de salida y las órdenes cierran la cuenta', () => {
    const runs = [result.optimization.breakout?.run, result.validation.breakout?.base, result.validation.breakout?.costsX2, result.ladder];
    for (const run of runs) {
      expect(sum(Object.values(run?.breakoutDetail?.byExitReason ?? {}))).toBe(run?.trades.length);
      expect(run?.breakoutDetail?.orders.filled).toBe(run?.trades.length);
      expect(run?.breakoutDetail?.lossOverPlanned).toBeLessThanOrEqual(run?.trades.length ?? -1);
      expectOrdersBalanced(run ?? {});
    }
  });

  it('con costos x2 salen las mismas operaciones con más comisiones', () => {
    const pair = result.validation.breakout;
    expect(pair?.costsX2.trades.map((t) => t.openedAt)).toEqual(pair?.base.trades.map((t) => t.openedAt));
    expect(pair?.costsX2.metrics.all.feesUsdt).toBeGreaterThan(pair?.base.metrics.all.feesUsdt ?? Number.POSITIVE_INFINITY);
  });

  it('con pocas operaciones no aprueba por el mínimo, y las operaciones de la aprobación son las de los dos tramos', () => {
    const total = (result.optimization.breakout?.run.metrics.all.n ?? -1) + (result.validation.breakout?.base.metrics.all.n ?? -1);
    expect(total).toBeLessThan(100);
    expect(result.approval.breakout).toMatchObject({ trades: total, minTrades: false, pass: false });
  });

  it('con 1d y DCA a la vez: el DCA no cambia y suma la validación combinada', () => {
    const both = runStudy(daily.data, requestFor(daily.days, ['dca', 'breakout']), configs);
    const dcaAlone = runStudy(daily.data, requestFor(daily.days, ['dca']), configs);
    expect(both.optimization.dca).toEqual(dcaAlone.optimization.dca);
    expect(both.validation.dca).toEqual(dcaAlone.validation.dca);
    expect(both.validation.breakout).toEqual(result.validation.breakout);
    expect(both.validation.combined?.params.strategies).toEqual(['dca', 'breakout']);
  });
});

describe('runStudy: combinaciones con breakout (TB-34)', () => {
  const lenient = { ...baseConfigs, backtest: parseBacktestConfig({ minTradesForSignificance: 1, minTradesForApproval: 1, maxDrawdownForApproval: 1 }) };

  it('con DCA, Grid y breakout trae las tres validaciones, la combinada, la escalera con las tres y tres aprobaciones', () => {
    const all = runStudy(scenario.data, requestFor(scenario.days, ['dca', 'grid', 'breakout']), lenient);
    expect(Object.keys(all.validation).sort()).toEqual(['breakout', 'combined', 'dca', 'grid']);
    expect(all.validation.combined?.params.strategies).toEqual(['dca', 'grid', 'breakout']);
    expect(all.ladder.params.strategies).toEqual(['dca', 'grid', 'breakout']);
    expect(Object.keys(all.approval).sort()).toEqual(['breakout', 'dca', 'grid']);
    expect(all.ladder.breakoutDetail).toBeDefined();
    expect(all.optimization.breakout?.run.params.strategies).toEqual(['breakout']);
    expect(all.optimization.dca).toHaveLength(4);
    expect(all.optimization.grid).toHaveLength(3);
  });

  it('el breakout, solo o con las otras, da lo mismo en su validación y en su optimización (cada estrategia corre sola)', () => {
    const alone = runStudy(scenario.data, requestFor(scenario.days, ['breakout']), lenient);
    const all = runStudy(scenario.data, requestFor(scenario.days, ['dca', 'grid', 'breakout']), lenient);
    // `params` trae también el TP y el rango elegidos para las otras estrategias (no influyen en el breakout): se compara lo que mide.
    const measured = (run: { trades: unknown; metrics: unknown; breakoutDetail?: unknown } | undefined) => ({ trades: run?.trades, metrics: run?.metrics, detail: run?.breakoutDetail });
    expect(measured(all.validation.breakout?.base)).toEqual(measured(alone.validation.breakout?.base));
    expect(measured(all.validation.breakout?.costsX2)).toEqual(measured(alone.validation.breakout?.costsX2));
    expect(measured(all.optimization.breakout?.run)).toEqual(measured(alone.optimization.breakout?.run));
    expect(all.approval.breakout).toEqual(alone.approval.breakout);
    expect(alone.validation.breakout?.base.trades.length).toBeGreaterThan(0);
  });

  it('agregar el breakout no cambia lo que da el DCA ni el Grid', () => {
    const without = runStudy(scenario.data, request, lenient);
    const withBreakout = runStudy(scenario.data, requestFor(scenario.days, ['dca', 'grid', 'breakout']), lenient);
    expect(withBreakout.optimization.dca).toEqual(without.optimization.dca);
    expect(withBreakout.optimization.grid).toEqual(without.optimization.grid);
    expect(withBreakout.optimization.chosen).toEqual(without.optimization.chosen);
    expect(withBreakout.validation.dca).toEqual(without.validation.dca);
    expect(withBreakout.validation.grid).toEqual(without.validation.grid);
    expect(withBreakout.approval.dca).toEqual(without.approval.dca);
    expect(withBreakout.approval.grid).toEqual(without.approval.grid);
  });

  it('sin el breakout el resultado no trae ninguna clave del breakout, aunque la config lo traiga con otra temporalidad', () => {
    const a = runStudy(scenario.data, request, baseConfigs);
    const b = runStudy(scenario.data, request, { ...baseConfigs, breakout: DAILY_BREAKOUT });
    expect(b).toEqual(a);
    expect(Object.keys(a.optimization)).not.toContain('breakout');
    expect(Object.keys(a.validation)).not.toContain('breakout');
    expect(Object.keys(a.approval)).not.toContain('breakout');
    for (const run of [a.ladder, a.validation.combined, a.validation.dca?.base, a.validation.grid?.costsX2]) {
      expect(Object.keys(run ?? {})).not.toContain('breakoutDetail');
      expect(Object.keys(run?.dataNotes ?? {})).not.toContain('breakoutOrders');
    }
  });

  it('con el breakout y la combinada, la combinada no tiene más operaciones de breakout que las que caben en el tramo de validación', () => {
    const both = runStudy(scenario.data, requestFor(scenario.days, ['dca', 'breakout']), lenient);
    const combined = both.validation.combined;
    expect(combined?.period).toEqual(both.split.validation);
    expect(combined?.trades.every((t) => t.strategy === 'dca' || t.strategy === 'breakout')).toBe(true);
    expect(combined?.trades.filter((t) => t.strategy === 'breakout').length).toBeLessThanOrEqual(both.validation.breakout?.base.trades.length ?? -1);
  });
});

describe('runStudy: órdenes canceladas del breakout dentro del estudio (TB-34)', () => {
  // El precio se desploma a un 30% desde la vela donde se llenó la primera operación: la orden puesta en ese cierre abre más allá del stop.
  const bars = cycleBars(cyclesFor(40));
  const days = Math.floor(bars.length / 24);
  const firstOpen = runStudy(scenario.data, requestFor(days, ['breakout']), baseConfigs).optimization.breakout?.run.trades[0]?.openedAt ?? 0;
  const crashed = bars.map((b) => (b.openTime < firstOpen ? b : { ...b, open: b.open * 0.3, high: b.high * 0.3, low: b.low * 0.3, close: b.close * 0.3 }));
  const result = runStudy({ [SYMBOL]: symbolDataFrom1h(SYMBOL, crashed) }, requestFor(days, ['breakout']), baseConfigs);

  it('la corrida de optimización cuenta al menos una orden cancelada y no la cuenta como llena ni vencida', () => {
    expect(firstOpen).toBeGreaterThan(T0);
    const orders = result.optimization.breakout?.run.breakoutDetail?.orders;
    expect(orders?.cancelledGap).toBeGreaterThan(0);
    expect(orders?.placed).toBeGreaterThan(orders?.filled ?? Number.POSITIVE_INFINITY);
    expect(orders?.filled).toBe(result.optimization.breakout?.run.trades.length);
  });

  it('en todas las corridas del estudio puestas = llenas + vencidas + canceladas por el stop', () => {
    for (const run of [result.optimization.breakout?.run, result.validation.breakout?.base, result.validation.breakout?.costsX2, result.ladder]) {
      expectOrdersBalanced(run ?? {});
    }
  });
});

describe('runStudy: aprobación del breakout con muchas operaciones (TB-34)', () => {
  it('con más de 100 operaciones entre optimización y validación cumple el mínimo; la expectativa y el drawdown se juzgan aparte', () => {
    const big = dataFor(cyclesFor(400));
    const result = runStudy(big.data, requestFor(big.days, ['breakout']), baseConfigs);
    const trades = (result.optimization.breakout?.run.metrics.all.n ?? 0) + (result.validation.breakout?.base.metrics.all.n ?? 0);
    expect(trades).toBeGreaterThan(100);
    expect(result.approval.breakout?.trades).toBe(trades);
    expect(result.approval.breakout?.minTrades).toBe(true);
    const validation = result.validation.breakout?.base.metrics.all;
    expect(result.approval.breakout?.expectancyPositive).toBe((validation?.expectancyUsdt ?? 0) > 0);
    // En este escenario todas las operaciones de la validación pierden: cumplir el mínimo no alcanza para aprobar.
    expect(validation?.expectancyUsdt).toBeLessThan(0);
    expect(result.approval.breakout?.pass).toBe(false);
  });

  it('con menos de 100 no cumple el mínimo aunque la validación gane', () => {
    const result = runStudy(scenario.data, requestFor(scenario.days, ['breakout']), baseConfigs);
    expect(result.approval.breakout?.trades).toBeLessThan(100);
    expect(result.approval.breakout?.minTrades).toBe(false);
    expect(result.approval.breakout?.pass).toBe(false);
  });
});

describe('runStudy: breakout en todo el período (TB-34)', () => {
  const lenient = { ...baseConfigs, backtest: parseBacktestConfig({ minTradesForSignificance: 1, minTradesForApproval: 1, maxDrawdownForApproval: 1 }) };
  const result = runStudy(scenario.data, requestFor(scenario.days, ['breakout']), lenient);
  const full = result.breakoutFullPeriod;
  const opt = result.optimization.breakout;
  const val = result.validation.breakout;

  it('la optimización también corre con costos x2: mismas operaciones, más comisiones', () => {
    expect(opt?.costsX2.period).toEqual(opt?.run.period);
    expect(opt?.costsX2.trades.map((t) => t.openedAt)).toEqual(opt?.run.trades.map((t) => t.openedAt));
    expect(opt?.costsX2.metrics.all.feesUsdt).toBeGreaterThan(opt?.run.metrics.all.feesUsdt ?? Number.POSITIVE_INFINITY);
  });

  const single = runSingle(scenario.data, requestFor(scenario.days, ['breakout']), lenient, 'fixed');

  it('todo el período es la corrida continua: n, expectativa y drawdown iguales a runSingle (la definición del DCA de referencia)', () => {
    expect(full?.base.n).toBeGreaterThan(0);
    expect(full?.base).toEqual({
      n: single.metrics.all.n,
      winRate: single.metrics.all.winRate,
      expectancyUsdt: single.metrics.all.expectancyUsdt,
      expectancyR: single.metrics.all.expectancyR,
      maxDrawdownPct: single.metrics.all.maxDrawdownPct,
    });
    expect(full?.base.maxDrawdownPct).toBe(single.metrics.all.maxDrawdownPct);
  });

  it('con x2 también coincide con el costsX2 de runSingle, y la expectativa en R no mejora', () => {
    const m = single.costsX2.metrics.all;
    expect(full?.costsX2).toEqual({ n: m.n, winRate: m.winRate, expectancyUsdt: m.expectancyUsdt, expectancyR: m.expectancyR, maxDrawdownPct: m.maxDrawdownPct });
    expect(full?.costsX2.expectancyR).toBeLessThanOrEqual(full?.base.expectancyR ?? Number.NEGATIVE_INFINITY);
  });

  it('las órdenes y las operaciones son las de la corrida continua con costos normales', () => {
    expect(full?.orders).toEqual(single.breakoutDetail?.orders);
    expect(full?.trades).toEqual(single.trades);
    expect(full?.trades.length).toBe(full?.base.n);
  });

  it('la corrida continua es interna: la optimización y la validación siguen siendo las de cada tramo', () => {
    expect(opt?.run.period).toEqual(result.split.optimization);
    expect(val?.base.period).toEqual(result.split.validation);
  });

  it('sin breakout no hay bloque de todo el período', () => {
    expect(runStudy(scenario.data, requestFor(scenario.days, ['dca']), baseConfigs).breakoutFullPeriod).toBeUndefined();
  });
});

// --- TB-34, vuelta de QA: el breakout sobre todo el período (optimización más validación) ---

describe('runStudy: breakoutFullPeriod en distintas combinaciones y bordes (TB-34)', () => {
  const lenient = { ...baseConfigs, backtest: parseBacktestConfig({ minTradesForSignificance: 1, minTradesForApproval: 1, maxDrawdownForApproval: 1 }) };
  type PlainBar = { openTime: number; open: number; high: number; low: number; close: number };
  const HOUR = 3_600_000;

  /** Escalones de 4h: cada bloque cierra sobre el canal. Cada `every` bloques el siguiente abre `drop` más abajo; sube `step` por bloque. 40 días. */
  function stairs(step: number, drop: number, every: number): { data: BacktestData; days: number } {
    const bars: PlainBar[] = [];
    let level = 100;
    for (let b = 0; b < 240; b += 1) {
      const base = b % every === every - 1 ? level - drop : level;
      for (let h = 0; h < 4; h += 1) bars.push({ openTime: T0 + (b * 4 + h) * HOUR, open: base, high: base + 0.5, low: base - 0.1, close: base + 0.3 });
      level = base + step;
    }
    return { data: { [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) }, days: 40 };
  }

  function flatBars(from: number, count: number, price: number): PlainBar[] {
    return Array.from({ length: count }, (_, i) => ({ openTime: T0 + (from + i) * HOUR, open: price, high: price + 0.1, low: price - 0.1, close: price }));
  }

  function allFinite(value: unknown): boolean {
    if (typeof value === 'number') return Number.isFinite(value);
    if (value !== null && typeof value === 'object') return Object.values(value).every(allFinite);
    return true;
  }

  it.each([[['dca', 'breakout']], [['dca', 'grid', 'breakout']], [['breakout', 'dca']]] as const)(
    '%j: el bloque de todo el período es el mismo que con el breakout solo y sale de la corrida continua',
    (strategies) => {
      const alone = runStudy(scenario.data, requestFor(scenario.days, ['breakout']), lenient);
      const result = runStudy(scenario.data, requestFor(scenario.days, strategies), lenient);
      expect(result.breakoutFullPeriod).toEqual(alone.breakoutFullPeriod);
      const full = result.breakoutFullPeriod;
      expect(full?.base.n).toBeGreaterThan(0);
      const single = runSingle(scenario.data, requestFor(scenario.days, ['breakout']), lenient, 'fixed');
      expect(full?.base.n).toBe(single.metrics.all.n);
      expect(full?.base.maxDrawdownPct).toBe(single.metrics.all.maxDrawdownPct);
      expect(full?.costsX2.n).toBe(full?.base.n);
      expect(full?.costsX2.expectancyR).toBeLessThanOrEqual(full?.base.expectancyR ?? Number.NEGATIVE_INFINITY);
      expect(allFinite(full)).toBe(true);
    },
  );

  it('operaciones en los dos tramos, órdenes vencidas en los dos: el bloque trae las órdenes de la corrida continua y n 12 con R x2 menor', () => {
    const { data, days } = stairs(3, 8, 6);
    const result = runStudy(data, requestFor(days, ['breakout']), lenient);
    expect(result.optimization.breakout?.run.breakoutDetail?.orders).toEqual({ placed: 16, filled: 6, expired: 10, cancelledGap: 0 });
    expect(result.validation.breakout?.base.breakoutDetail?.orders).toEqual({ placed: 19, filled: 6, expired: 13, cancelledGap: 0 });
    expect(result.breakoutFullPeriod?.orders).toEqual({ placed: 34, filled: 12, expired: 22, cancelledGap: 0 });
    expect(result.breakoutFullPeriod?.base.n).toBe(12);
    expect(result.breakoutFullPeriod?.costsX2.n).toBe(12);
    expect(result.breakoutFullPeriod?.costsX2.expectancyR).toBeLessThan(result.breakoutFullPeriod?.base.expectancyR ?? Number.NEGATIVE_INFINITY);
  });

  it('órdenes vencidas y canceladas en los dos tramos y ninguna operación: las suma y no da NaN', () => {
    const { data, days } = stairs(1, 4, 7);
    const result = runStudy(data, requestFor(days, ['breakout']), lenient);
    const tramo = { placed: 30, filled: 0, expired: 20, cancelledGap: 10 };
    expect(result.optimization.breakout?.run.breakoutDetail?.orders).toEqual(tramo);
    expect(result.validation.breakout?.base.breakoutDetail?.orders).toEqual(tramo);
    expect(result.breakoutFullPeriod?.orders).toEqual({ placed: 60, filled: 0, expired: 40, cancelledGap: 20 });
    expect(result.breakoutFullPeriod?.base).toEqual({ n: 0, winRate: 0, expectancyUsdt: 0, expectancyR: 0, maxDrawdownPct: 0 });
    expect(allFinite(result.breakoutFullPeriod)).toBe(true);
  });

  it('la validación sin operaciones: el bloque es el de la corrida continua, con las de la optimización', () => {
    const head = cycleBars(cyclesFor(20));
    const last = head[head.length - 1]?.close ?? 100;
    const bars = [...head, ...flatBars(head.length, 24 * 30, last)];
    const days = Math.floor(bars.length / 24);
    const result = runStudy({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) }, requestFor(days, ['breakout']), lenient);
    expect(result.validation.breakout?.base.metrics.all.n).toBe(0);
    const optimization = result.optimization.breakout?.run.metrics.all;
    expect(optimization?.n).toBeGreaterThan(0);
    const single = runSingle({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) }, requestFor(days, ['breakout']), lenient, 'fixed');
    expect(result.breakoutFullPeriod?.base.n).toBe(single.metrics.all.n);
    expect(result.breakoutFullPeriod?.base.n).toBeGreaterThanOrEqual(optimization?.n ?? Number.POSITIVE_INFINITY);
    expect(result.breakoutFullPeriod?.base.maxDrawdownPct).toBe(single.metrics.all.maxDrawdownPct);
    expect(result.breakoutFullPeriod?.base.maxDrawdownPct).toBeGreaterThan(0);
    expect(allFinite(result.breakoutFullPeriod)).toBe(true);
  });

  it('la optimización sin operaciones: el bloque queda con las de la validación', () => {
    const tail = cycleBars(cyclesFor(12), T0 + 24 * 50 * HOUR);
    const bars = [...flatBars(0, 24 * 50, 100), ...tail];
    const days = Math.floor(bars.length / 24);
    const result = runStudy({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) }, requestFor(days, ['breakout']), lenient);
    expect(result.optimization.breakout?.run.metrics.all.n).toBe(0);
    const validation = result.validation.breakout?.base.metrics.all;
    expect(validation?.n).toBeGreaterThan(0);
    expect(result.breakoutFullPeriod?.base.n).toBe(validation?.n);
    expect(result.breakoutFullPeriod?.base.expectancyUsdt).toBeCloseTo(validation?.expectancyUsdt ?? Number.NaN, 12);
    expect(allFinite(result.breakoutFullPeriod)).toBe(true);
  });

  it('una racha de pérdidas que cruza el corte da el drawdown de la curva continua, mayor que el de cada tramo', () => {
    const wins = (n: number): Cycle[] => Array.from({ length: n }, () => ({ trend: 30, pullback: 6, after: 'tp' as const }));
    const losses = (n: number): Cycle[] => Array.from({ length: n }, () => ({ trend: 30, pullback: 6, after: 'stop' as const, wick: 8 }));
    const built = dataFor([...wins(20), ...losses(12), ...wins(8)]);
    const result = runStudy(built.data, requestFor(built.days, ['breakout']), lenient);
    // Cada tramo se mide con capital realizado; el total ya no (se mide valuado al mercado). Aun así, la racha que cruza el corte hace que el total supere a cada tramo.
    const realized = (trades: BacktestTrade[] | undefined): number =>
      computeMetrics(trades ?? [], { startCapital: lenient.backtest.fixedCapital, minTradesForSignificance: 1 }).maxDrawdownPct;
    const first = realized(result.optimization.breakout?.run.trades);
    const second = realized(result.validation.breakout?.base.trades);
    const full = result.breakoutFullPeriod?.base.maxDrawdownPct ?? -1;
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(0);
    expect(full).toBeGreaterThan(first);
    expect(full).toBeGreaterThan(second);
    expect(result.breakoutFullPeriod?.costsX2.maxDrawdownPct).toBeGreaterThanOrEqual(full);
  });
});

// --- TB-34, verificación del drawdown valuado al mercado: 1d, curva realizada, órdenes y conteo de variantes ---

describe('runStudy: breakoutFullPeriod igual a la corrida continua en 1d, órdenes y variantes (TB-34)', () => {
  const lenient = { ...baseConfigs, backtest: parseBacktestConfig({ minTradesForSignificance: 1, minTradesForApproval: 1, maxDrawdownForApproval: 1 }) };
  const daily = dailyScenario(cyclesFor(40));
  const dailyConfigs = { ...lenient, breakout: DAILY_BREAKOUT };
  const dailyRequest = requestFor(daily.days, ['breakout']);
  const studyDaily = runStudy(daily.data, dailyRequest, dailyConfigs);
  const singleDaily = runSingle(daily.data, dailyRequest, dailyConfigs, 'fixed');
  const measured = (m: { n: number; winRate: number; expectancyUsdt: number; expectancyR: number; maxDrawdownPct: number }) => ({
    n: m.n, winRate: m.winRate, expectancyUsdt: m.expectancyUsdt, expectancyR: m.expectancyR, maxDrawdownPct: m.maxDrawdownPct,
  });

  it('en 1d, base y x2 coinciden con runSingle y con su costsX2', () => {
    expect(studyDaily.breakoutFullPeriod?.base.n).toBeGreaterThan(0);
    expect(studyDaily.breakoutFullPeriod?.base).toEqual(measured(singleDaily.metrics.all));
    expect(studyDaily.breakoutFullPeriod?.costsX2).toEqual(measured(singleDaily.costsX2.metrics.all));
    expect(studyDaily.breakoutFullPeriod?.trades).toEqual(singleDaily.trades);
  });

  it('el drawdown valuado al mercado es mayor o igual que el realizado de las mismas operaciones', () => {
    for (const [data, req, configs] of [
      [scenario.data, requestFor(scenario.days, ['breakout']), lenient],
      [daily.data, dailyRequest, dailyConfigs],
    ] as const) {
      const full = runStudy(data, req, configs).breakoutFullPeriod;
      const realized = computeMetrics(full?.trades ?? [], { startCapital: configs.backtest.fixedCapital, minTradesForSignificance: 1 }).maxDrawdownPct;
      expect(full?.base.maxDrawdownPct).toBeGreaterThanOrEqual(realized);
      expect(full?.base.maxDrawdownPct).toBeGreaterThan(0);
    }
  });

  it('puestas = llenas + vencidas + canceladas en el bloque de todo el período (4h, 1d y con precio desplomado)', () => {
    const bars = cycleBars(cyclesFor(40));
    const days = Math.floor(bars.length / 24);
    const firstOpen = runStudy(scenario.data, requestFor(days, ['breakout']), baseConfigs).breakoutFullPeriod?.trades[0]?.openedAt ?? 0;
    const crashed = bars.map((b) => (b.openTime < firstOpen ? b : { ...b, open: b.open * 0.3, high: b.high * 0.3, low: b.low * 0.3, close: b.close * 0.3 }));
    const crashedFull = runStudy({ [SYMBOL]: symbolDataFrom1h(SYMBOL, crashed) }, requestFor(days, ['breakout']), baseConfigs).breakoutFullPeriod;
    expect(crashedFull?.orders.cancelledGap).toBeGreaterThan(0);
    const blocks = [studyDaily.breakoutFullPeriod, runStudy(scenario.data, requestFor(scenario.days, ['breakout']), lenient).breakoutFullPeriod, crashedFull];
    for (const block of blocks) {
      const o = block?.orders;
      expect(o?.placed).toBeGreaterThan(0);
      expect(o?.placed).toBe((o?.filled ?? -1) + (o?.expired ?? -1) + (o?.cancelledGap ?? -1));
      expect(o?.filled).toBe(block?.trades.length);
    }
  });

  it('un estudio con breakout cuenta una sola variante de breakout en el registro: la corrida continua no suma', () => {
    const run = { strategies: ['breakout'] as const, mode: 'study' as const, symbols: [SYMBOL], from: '2025-01-01', to: '2025-03-31', capital: 'fixed' as const };
    const record = variantRecordOf(run, lenient, Date.UTC(2026, 11, 10));
    expect(record.tried).toEqual({ breakout: 1 });
    expect(countVariants([record], { strategies: ['breakout'], from: run.from, to: run.to }).breakout).toBe(1);
    // Con DCA y Grid al lado el breakout sigue en 1 (4 y 3 son los candidatos de esas dos).
    const all = variantRecordOf({ ...run, strategies: ['dca', 'grid', 'breakout'] }, lenient, Date.UTC(2026, 11, 10));
    expect(all.tried).toEqual({ dca: 4, grid: 3, breakout: 1 });
  });
});

describe('runStudy: sin breakout no corre el motor del breakout (TB-34)', () => {
  it('con dca y grid ninguna corrida del motor incluye el breakout', () => {
    const spy = vi.mocked(runBacktest);
    spy.mockClear();
    runStudy(scenario.data, requestFor(scenario.days, ['dca', 'grid']), baseConfigs);
    expect(spy.mock.calls.length).toBeGreaterThan(0);
    expect(spy.mock.calls.filter(([, spec]) => spec.strategies.includes('breakout'))).toEqual([]);
  });
});
