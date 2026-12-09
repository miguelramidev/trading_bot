// Prueba evaluateSignal, summarizeGridPlan y summarizeDcaPlan (reglas de rechazo y límites diarios, TB-12): un caso por
// código de rechazo con sus bordes, el orden de las reglas, entrada inválida, los resúmenes de los planes de $20 de
// cada estrategia y el efecto del deslizamiento en la pérdida del peor caso de los planes.
import { describe, expect, it } from 'vitest';
import { defaultRiskConfig, parseRiskConfig, type RiskConfig } from '../config/risk.js';
import type { SymbolFilters } from '../exchange/types.js';
import type { HlcBar } from '../indicators/index.js';
import type { Regime, RegimeReading } from '../regime/detector.js';
import { buildDcaPlan } from '../strategies/dca/plan.js';
import type { DcaInput, DcaPlan } from '../strategies/dca/types.js';
import { planGridNeutral, type GridPlan } from '../strategies/grid-neutral/plan.js';
import { flatFourHourSeries, hourlySeries, mirror, solFilters } from '../../tests/fixtures/dca/candles.js';
import {
  evaluateSignal,
  summarizeDcaPlan,
  summarizeGridPlan,
  type ClosedResult,
  type RiskSignalSummary,
  type RiskState,
} from './rules.js';

const NOW = Date.UTC(2026, 5, 10, 12, 0, 0);
const DAY_START = Date.UTC(2026, 5, 10, 0, 0, 0);
const HOUR = 3_600_000;

function state(overrides: Partial<RiskState> = {}): RiskState {
  return {
    openBots: 0,
    closedResults: [],
    stageStartCapital: 20,
    currentCapital: 20,
    paused: false,
    now: NOW,
    ...overrides,
  };
}

/** Señal de un solo take profit y stop que pasa todas las reglas con capital 20: pérdida 1 (5%), costos 0,04 de 2. */
function single(overrides: Record<string, unknown> = {}): RiskSignalSummary {
  return {
    strategy: 'single',
    capital: 20,
    regime: 'lateral',
    hasStop: true,
    maxLossUsdt: 1,
    feesUsdt: 0.01,
    fundingRate: 0.0001,
    fundingNotionalUsdt: 100,
    expectedProfitUsdt: 2,
    rewardRisk: 2.5,
    ...overrides,
  };
}

function withConfig(overrides: Record<string, unknown>): RiskConfig {
  return parseRiskConfig(overrides);
}

function loss(closedAt: Date | number): ClosedResult {
  return { closedAt, outcome: 'loss' };
}
function win(closedAt: Date | number): ClosedResult {
  return { closedAt, outcome: 'win' };
}

function expectRejected(decision: ReturnType<typeof evaluateSignal>, code: string): void {
  expect(decision.ok).toBe(false);
  if (decision.ok) return;
  expect(decision.code).toBe(code);
  expect(decision.reason.length).toBeGreaterThan(10);
}

describe('evaluateSignal: caso normal', () => {
  it('deja pasar una señal sana con la cuenta en orden', () => {
    expect(evaluateSignal(single(), state())).toEqual({ ok: true });
  });

  it('usa la configuración por defecto si no se pasa ninguna', () => {
    // Con la de por defecto minRewardRisk es 2: 1,99 rechaza; con una configuración que lo baja a 1,5 pasa.
    expectRejected(evaluateSignal(single({ rewardRisk: 1.99 }), state()), 'reward_risk');
    expect(evaluateSignal(single({ rewardRisk: 1.99 }), state(), withConfig({ minRewardRisk: 1.5 }))).toEqual({ ok: true });
  });
});

describe('evaluateSignal: paused y stage_drawdown', () => {
  it('rechaza con paused aunque el drawdown sea 0', () => {
    expectRejected(evaluateSignal(single(), state({ paused: true })), 'paused');
  });

  it('stage_drawdown trae pause: true para que quien llama persista la pausa', () => {
    const d = evaluateSignal(single(), state({ stageStartCapital: 100, currentCapital: 70 }));
    expect(d).toMatchObject({ ok: false, code: 'stage_drawdown', pause: true });
  });

  it('paused no trae pause: el flag ya está puesto', () => {
    const d = evaluateSignal(single(), state({ paused: true }));
    expect(d.ok).toBe(false);
    expect('pause' in d).toBe(false);
  });

  it('capital 71 de 100 (29%) sin el flag pasa; con el flag rechaza con paused y sin pause: la recuperación no levanta la pausa', () => {
    const base = { stageStartCapital: 100, currentCapital: 71 };
    expect(evaluateSignal(single({ capital: 71 }), state(base))).toEqual({ ok: true });
    const paused = evaluateSignal(single({ capital: 71 }), state({ ...base, paused: true }));
    expectRejected(paused, 'paused');
    expect('pause' in paused).toBe(false);
  });

  it('paused va antes que stage_drawdown', () => {
    expectRejected(evaluateSignal(single(), state({ paused: true, currentCapital: 10 })), 'paused');
  });

  it('una caída del 30% justo rechaza con stage_drawdown', () => {
    expectRejected(evaluateSignal(single(), state({ stageStartCapital: 100, currentCapital: 70 })), 'stage_drawdown');
  });

  it('una caída del 29,99% pasa', () => {
    expect(evaluateSignal(single({ capital: 70 }), state({ stageStartCapital: 100, currentCapital: 70.01 }))).toEqual({
      ok: true,
    });
  });

  it('una caída mayor del 30% rechaza, y ganar capital sobre el inicio de la etapa no rechaza', () => {
    expectRejected(evaluateSignal(single(), state({ stageStartCapital: 100, currentCapital: 10 })), 'stage_drawdown');
    expect(evaluateSignal(single(), state({ stageStartCapital: 20, currentCapital: 40 })).ok).toBe(true);
  });

  it('respeta un stageDrawdownPause más bajo de la configuración (10%)', () => {
    const config = withConfig({ stageDrawdownPause: 0.1 });
    expectRejected(evaluateSignal(single(), state({ stageStartCapital: 100, currentCapital: 90 }), config), 'stage_drawdown');
    expect(evaluateSignal(single(), state({ stageStartCapital: 100, currentCapital: 90.01 }), config).ok).toBe(true);
  });

  it('con la caída en 0 y sin pausa no rechaza por pausa; las reglas nunca levantan la pausa (el estado no cambia)', () => {
    const s = state({ paused: true });
    const copy = structuredClone(s);
    evaluateSignal(single(), s);
    expect(s).toEqual(copy);
  });
});

describe('evaluateSignal: daily_losses', () => {
  it('dos pérdidas seguidas en el día rechazan', () => {
    const closedResults = [loss(DAY_START + HOUR), loss(DAY_START + 2 * HOUR)];
    expectRejected(evaluateSignal(single(), state({ closedResults })), 'daily_losses');
  });

  it('pérdida, ganancia, pérdida pasa (la ganancia corta la racha)', () => {
    const closedResults = [loss(DAY_START + HOUR), win(DAY_START + 2 * HOUR), loss(DAY_START + 3 * HOUR)];
    expect(evaluateSignal(single(), state({ closedResults })).ok).toBe(true);
  });

  it('ganancia, pérdida, pérdida rechaza', () => {
    const closedResults = [win(DAY_START + HOUR), loss(DAY_START + 2 * HOUR), loss(DAY_START + 3 * HOUR)];
    expectRejected(evaluateSignal(single(), state({ closedResults })), 'daily_losses');
  });

  it('una sola pérdida o ninguna resultado no rechaza', () => {
    expect(evaluateSignal(single(), state({ closedResults: [loss(DAY_START + HOUR)] })).ok).toBe(true);
    expect(evaluateSignal(single(), state({ closedResults: [] })).ok).toBe(true);
  });

  it('dos pérdidas del día anterior (la última a las 23:59:59) no cuentan', () => {
    const closedResults = [loss(DAY_START - 2 * HOUR), loss(DAY_START - 1000)];
    expect(evaluateSignal(single(), state({ closedResults, now: DAY_START + 1000 })).ok).toBe(true);
  });

  it('una pérdida del día anterior y una de hoy no suman: pasa', () => {
    const closedResults = [loss(DAY_START - 1), loss(DAY_START)];
    expect(evaluateSignal(single(), state({ closedResults })).ok).toBe(true);
  });

  it('las dos pérdidas del día siguen bloqueando hasta las 23:59:59 y se liberan a las 00:00 UTC', () => {
    const closedResults = [loss(DAY_START + HOUR), loss(DAY_START + 2 * HOUR)];
    const lastSecond = DAY_START + 24 * HOUR - 1000;
    expectRejected(evaluateSignal(single(), state({ closedResults, now: lastSecond })), 'daily_losses');
    expect(evaluateSignal(single(), state({ closedResults, now: DAY_START + 24 * HOUR })).ok).toBe(true);
  });

  it('una pérdida justo a las 00:00:00.000 UTC cuenta para ese día', () => {
    const closedResults = [loss(DAY_START), loss(DAY_START + 1)];
    expectRejected(evaluateSignal(single(), state({ closedResults })), 'daily_losses');
  });

  it('los resultados desordenados se ordenan por hora de cierre: L(10) L(11) W(12) en otro orden sigue rechazando', () => {
    const closedResults = [win(DAY_START + 12 * HOUR - 1), loss(DAY_START + 10 * HOUR), loss(DAY_START + 11 * HOUR)];
    expectRejected(evaluateSignal(single(), state({ closedResults })), 'daily_losses');
  });

  it('los resultados desordenados: L(10) W(11) L(12) escritos como L, L, W pasa (el orden del arreglo no cuenta)', () => {
    const closedResults = [loss(DAY_START + 10 * HOUR), loss(DAY_START + 12 * HOUR), win(DAY_START + 11 * HOUR)];
    expect(evaluateSignal(single(), state({ closedResults })).ok).toBe(true);
  });

  it('acepta now y closedAt como Date y como milisegundos, mezclados', () => {
    const closedResults = [loss(new Date(DAY_START + HOUR)), loss(DAY_START + 2 * HOUR)];
    expectRejected(evaluateSignal(single(), state({ closedResults, now: new Date(NOW) })), 'daily_losses');
    expect(evaluateSignal(single(), state({ closedResults, now: new Date(DAY_START + 24 * HOUR) })).ok).toBe(true);
  });

  it('los resultados con closedAt posterior a now se ignoran', () => {
    const future = [loss(NOW + HOUR), loss(NOW + 2 * HOUR)];
    expect(evaluateSignal(single(), state({ closedResults: future })).ok).toBe(true);
    // Una pérdida pasada y una futura no suman.
    expect(evaluateSignal(single(), state({ closedResults: [loss(NOW - HOUR), loss(NOW + HOUR)] })).ok).toBe(true);
    // Una pérdida justo en now sí cuenta.
    expectRejected(evaluateSignal(single(), state({ closedResults: [loss(NOW - HOUR), loss(NOW)] })), 'daily_losses');
  });

  it('un resultado futuro no corta la racha del día', () => {
    const closedResults = [loss(DAY_START + HOUR), loss(DAY_START + 2 * HOUR), win(NOW + HOUR)];
    expectRejected(evaluateSignal(single(), state({ closedResults })), 'daily_losses');
  });

  it('con maxConsecutiveLossesPerDay 3 dos pérdidas pasan y tres rechazan', () => {
    const config = withConfig({ maxConsecutiveLossesPerDay: 3 });
    const two = [loss(DAY_START + HOUR), loss(DAY_START + 2 * HOUR)];
    expect(evaluateSignal(single(), state({ closedResults: two }), config).ok).toBe(true);
    expectRejected(evaluateSignal(single(), state({ closedResults: [...two, loss(DAY_START + 3 * HOUR)] }), config), 'daily_losses');
  });

  it('va antes que max_open_bots', () => {
    const closedResults = [loss(DAY_START + HOUR), loss(DAY_START + 2 * HOUR)];
    expectRejected(evaluateSignal(single(), state({ closedResults, openBots: 5 })), 'daily_losses');
  });
});

describe('evaluateSignal: max_open_bots', () => {
  it('con capital 49,99 y 1 bot abierto rechaza', () => {
    expectRejected(
      evaluateSignal(single({ capital: 49.99 }), state({ openBots: 1, stageStartCapital: 49.99, currentCapital: 49.99 })),
      'max_open_bots',
    );
  });

  it('con capital 49,99 y 0 bots pasa', () => {
    expect(
      evaluateSignal(single({ capital: 49.99 }), state({ openBots: 0, stageStartCapital: 49.99, currentCapital: 49.99 })).ok,
    ).toBe(true);
  });

  it('con capital 50 y 1 bot pasa; con 2 rechaza', () => {
    const base = { stageStartCapital: 50, currentCapital: 50 };
    expect(evaluateSignal(single({ capital: 50 }), state({ ...base, openBots: 1 })).ok).toBe(true);
    expectRejected(evaluateSignal(single({ capital: 50 }), state({ ...base, openBots: 2 })), 'max_open_bots');
  });

  it('con mucho capital el tope sigue siendo 2', () => {
    const base = { stageStartCapital: 5000, currentCapital: 5000 };
    expectRejected(evaluateSignal(single({ capital: 5000, maxLossUsdt: 1 }), state({ ...base, openBots: 3 })), 'max_open_bots');
  });

  it('usa el capital actual (no el del inicio de la etapa) para elegir el tope', () => {
    // Empezó en 60 y cayó a 49 (18%, sin pausa): rige el tope de 1 bot.
    expectRejected(
      evaluateSignal(single({ capital: 49 }), state({ openBots: 1, stageStartCapital: 60, currentCapital: 49 })),
      'max_open_bots',
    );
  });

  it('respeta los topes y el umbral de la configuración', () => {
    const config = withConfig({ maxOpenBotsBelowThreshold: 2, maxOpenBotsAboveThreshold: 3, openBotsCapitalThreshold: 100 });
    expect(evaluateSignal(single(), state({ openBots: 1 }), config).ok).toBe(true);
    expectRejected(evaluateSignal(single(), state({ openBots: 2 }), config), 'max_open_bots');
  });
});

describe('evaluateSignal: reglas de la señal', () => {
  it('no_stop: sin stop loss rechaza', () => {
    expectRejected(evaluateSignal(single({ hasStop: false }), state()), 'no_stop');
  });

  it('regime_doubtful: régimen dudoso rechaza; lateral y tendencias pasan', () => {
    expectRejected(evaluateSignal(single({ regime: 'dudoso' }), state()), 'regime_doubtful');
    for (const regime of ['lateral', 'tendencia_alcista', 'tendencia_bajista']) {
      expect(evaluateSignal(single({ regime }), state()).ok, regime).toBe(true);
    }
  });

  it('worst_case_loss: 5% justo del capital pasa y un poco más rechaza', () => {
    expect(evaluateSignal(single({ maxLossUsdt: 1 }), state()).ok).toBe(true);
    expectRejected(evaluateSignal(single({ maxLossUsdt: 1.000001 }), state()), 'worst_case_loss');
  });

  it('worst_case_loss: el 5% se mide sobre el capital de la señal (1000 -> 50)', () => {
    const big = state({ stageStartCapital: 1000, currentCapital: 1000 });
    expect(evaluateSignal(single({ capital: 1000, maxLossUsdt: 50 }), big).ok).toBe(true);
    expectRejected(evaluateSignal(single({ capital: 1000, maxLossUsdt: 50.01 }), big), 'worst_case_loss');
  });

  it('worst_case_loss: si currentCapital es menor que el capital de la señal manda el menor (10 -> 0,5)', () => {
    const low = state({ stageStartCapital: 10, currentCapital: 10 });
    expect(evaluateSignal(single({ capital: 20, maxLossUsdt: 0.5 }), low).ok).toBe(true);
    expectRejected(evaluateSignal(single({ capital: 20, maxLossUsdt: 0.6 }), low), 'worst_case_loss');
  });

  it('worst_case_loss: si el capital de la señal es menor que el actual manda el de la señal (10 -> 0,5)', () => {
    const high = state({ stageStartCapital: 20, currentCapital: 20 });
    expect(evaluateSignal(single({ capital: 10, maxLossUsdt: 0.5 }), high).ok).toBe(true);
    expectRejected(evaluateSignal(single({ capital: 10, maxLossUsdt: 0.6 }), high), 'worst_case_loss');
  });

  it('worst_case_loss: con 0.03 de configuración, 3% justo pasa y más rechaza', () => {
    const config = withConfig({ maxWorstCaseLossPct: 0.03 });
    expect(evaluateSignal(single({ maxLossUsdt: 0.6 }), state(), config).ok).toBe(true);
    expectRejected(evaluateSignal(single({ maxLossUsdt: 0.61 }), state(), config), 'worst_case_loss');
  });

  it('reward_risk: una señal single con 1,99 rechaza y con 2 pasa', () => {
    expectRejected(evaluateSignal(single({ rewardRisk: 1.99 }), state()), 'reward_risk');
    expect(evaluateSignal(single({ rewardRisk: 2 }), state()).ok).toBe(true);
    expect(evaluateSignal(single({ rewardRisk: 3 }), state()).ok).toBe(true);
  });

  it('reward_risk: respeta minRewardRisk de la configuración', () => {
    expectRejected(evaluateSignal(single({ rewardRisk: 2.5 }), state(), withConfig({ minRewardRisk: 3 })), 'reward_risk');
    expect(evaluateSignal(single({ rewardRisk: 1 }), state(), withConfig({ minRewardRisk: 1 })).ok).toBe(true);
  });

  it('reward_risk: nunca rechaza una señal de grid o de dca (no llevan relación ganancia/riesgo)', () => {
    for (const strategy of ['grid', 'dca']) {
      const signal = single({ strategy, rewardRisk: undefined });
      expect(evaluateSignal(signal, state()).ok, strategy).toBe(true);
      // Aunque traiga un valor bajo suelto, no se aplica.
      expect(evaluateSignal(single({ strategy, rewardRisk: 0.1 }), state()).ok, strategy).toBe(true);
    }
  });

  it('cost_to_profit: comisiones + funding de 20% justo de la ganancia pasa y un poco más rechaza', () => {
    const exact = single({ expectedProfitUsdt: 1, feesUsdt: 0.2, fundingNotionalUsdt: 0 });
    expect(evaluateSignal(exact, state()).ok).toBe(true);
    const over = single({ expectedProfitUsdt: 1, feesUsdt: 0.2000001, fundingNotionalUsdt: 0 });
    expectRejected(evaluateSignal(over, state()), 'cost_to_profit');
  });

  it('cost_to_profit: el funding es |tasa| x 3 x notional (0,0005 x 3 x 100 = 0,15)', () => {
    // 0,15 + 0,05 de comisiones = 0,2 de 1: justo, pasa. Un poco más de comisión rechaza.
    expect(
      evaluateSignal(single({ expectedProfitUsdt: 1, feesUsdt: 0.05, fundingRate: 0.0005, fundingNotionalUsdt: 100 }), state()).ok,
    ).toBe(true);
    expectRejected(
      evaluateSignal(single({ expectedProfitUsdt: 1, feesUsdt: 0.0501, fundingRate: 0.0005, fundingNotionalUsdt: 100 }), state()),
      'cost_to_profit',
    );
  });

  it('cost_to_profit: una tasa negativa usa su valor absoluto', () => {
    const positive = evaluateSignal(single({ expectedProfitUsdt: 1, feesUsdt: 0.05, fundingRate: 0.001, fundingNotionalUsdt: 100 }), state());
    const negative = evaluateSignal(single({ expectedProfitUsdt: 1, feesUsdt: 0.05, fundingRate: -0.001, fundingNotionalUsdt: 100 }), state());
    expectRejected(positive, 'cost_to_profit');
    expectRejected(negative, 'cost_to_profit');
    // Una tasa negativa chica (cobra a favor en la realidad) no se resta del costo: no abarata la señal.
    const small = evaluateSignal(single({ expectedProfitUsdt: 1, feesUsdt: 0.19, fundingRate: -0.0001, fundingNotionalUsdt: 100 }), state());
    expectRejected(small, 'cost_to_profit');
  });

  it('cost_to_profit: ganancia esperada 0 o negativa rechaza aunque no haya costos', () => {
    expectRejected(evaluateSignal(single({ expectedProfitUsdt: 0, feesUsdt: 0, fundingNotionalUsdt: 0 }), state()), 'cost_to_profit');
    expectRejected(evaluateSignal(single({ expectedProfitUsdt: -1, feesUsdt: 0, fundingNotionalUsdt: 0 }), state()), 'cost_to_profit');
  });

  it('cost_to_profit: respeta maxCostToProfitRatio de la configuración (50%)', () => {
    const signal = single({ expectedProfitUsdt: 1, feesUsdt: 0.4, fundingNotionalUsdt: 0 });
    expectRejected(evaluateSignal(signal, state()), 'cost_to_profit');
    expect(evaluateSignal(signal, state(), withConfig({ maxCostToProfitRatio: 0.5 })).ok).toBe(true);
  });
});

describe('evaluateSignal: orden de las reglas (gana el primer rechazo)', () => {
  it('el estado que rompe todo se rechaza de a una regla, en el orden documentado', () => {
    const bad = { hasStop: false, regime: 'dudoso', maxLossUsdt: 5, rewardRisk: 1, expectedProfitUsdt: 0.1, feesUsdt: 1 };
    const twoLosses = [loss(DAY_START + HOUR), loss(DAY_START + 2 * HOUR)];
    const steps: [RiskState, string][] = [
      [state({ paused: true, closedResults: twoLosses, openBots: 3, stageStartCapital: 100, currentCapital: 60 }), 'paused'],
      [state({ closedResults: twoLosses, openBots: 3, stageStartCapital: 100, currentCapital: 60 }), 'stage_drawdown'],
      [state({ closedResults: twoLosses, openBots: 3, stageStartCapital: 100, currentCapital: 100 }), 'daily_losses'],
      [state({ openBots: 3, stageStartCapital: 100, currentCapital: 100 }), 'max_open_bots'],
      [state({ stageStartCapital: 100, currentCapital: 100 }), 'no_stop'],
    ];
    for (const [st, expected] of steps) {
      const d = evaluateSignal(single(bad), st);
      expect(d.ok ? 'ok' : d.code).toBe(expected);
    }
  });

  it('cada regla de la señal se ve cuando se corrigen las anteriores', () => {
    const bad = { hasStop: false, regime: 'dudoso', maxLossUsdt: 5, rewardRisk: 1, expectedProfitUsdt: 0.1, feesUsdt: 1 };
    const codes: string[] = [];
    const fixes: Record<string, unknown>[] = [
      { hasStop: true },
      { regime: 'lateral' },
      { maxLossUsdt: 1 },
      { rewardRisk: 2 },
      { expectedProfitUsdt: 100 },
    ];
    let current: Record<string, unknown> = { ...bad };
    for (const fix of fixes) {
      const d = evaluateSignal(single(current), state());
      codes.push(d.ok ? 'ok' : d.code);
      current = { ...current, ...fix };
    }
    codes.push(evaluateSignal(single(current), state()).ok ? 'ok' : 'rechazo');
    expect(codes).toEqual(['no_stop', 'regime_doubtful', 'worst_case_loss', 'reward_risk', 'cost_to_profit', 'ok']);
  });

  it('el estado se mira antes que la señal: paused con una señal sin stop devuelve paused', () => {
    expectRejected(evaluateSignal(single({ hasStop: false }), state({ paused: true })), 'paused');
    expectRejected(evaluateSignal(single({ hasStop: false }), state({ openBots: 1 })), 'max_open_bots');
  });

  it('stage_drawdown va antes que daily_losses y max_open_bots', () => {
    const closedResults = [loss(DAY_START + HOUR), loss(DAY_START + 2 * HOUR)];
    expectRejected(
      evaluateSignal(single(), state({ closedResults, openBots: 9, stageStartCapital: 100, currentCapital: 60 })),
      'stage_drawdown',
    );
  });
});

describe('evaluateSignal: invalid_input', () => {
  const stateFields = ['openBots', 'stageStartCapital', 'currentCapital'] as const;
  for (const field of stateFields) {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      it(`el estado con ${field} = ${bad} se rechaza con invalid_input`, () => {
        expectRejected(evaluateSignal(single(), state({ [field]: bad })), 'invalid_input');
      });
    }
  }

  it('openBots no entero o negativo se rechaza', () => {
    expectRejected(evaluateSignal(single(), state({ openBots: 1.5 })), 'invalid_input');
    expectRejected(evaluateSignal(single(), state({ openBots: -1 })), 'invalid_input');
  });

  it('stageStartCapital 0 o negativo se rechaza (no se divide por cero)', () => {
    expectRejected(evaluateSignal(single(), state({ stageStartCapital: 0 })), 'invalid_input');
    expectRejected(evaluateSignal(single(), state({ stageStartCapital: -20 })), 'invalid_input');
  });

  it('currentCapital negativo se rechaza; 0 es válido (cae 100% y rechaza por stage_drawdown)', () => {
    expectRejected(evaluateSignal(single(), state({ currentCapital: -1 })), 'invalid_input');
    expectRejected(evaluateSignal(single(), state({ currentCapital: 0 })), 'stage_drawdown');
  });

  it('now inválido (NaN, Infinity, Date inválida) se rechaza', () => {
    expectRejected(evaluateSignal(single(), state({ now: Number.NaN })), 'invalid_input');
    expectRejected(evaluateSignal(single(), state({ now: Number.POSITIVE_INFINITY })), 'invalid_input');
    expectRejected(evaluateSignal(single(), state({ now: new Date('no es una fecha') })), 'invalid_input');
  });

  it('un closedAt inválido se rechaza, aunque sea de otro día', () => {
    expectRejected(evaluateSignal(single(), state({ closedResults: [loss(Number.NaN)] })), 'invalid_input');
    expectRejected(evaluateSignal(single(), state({ closedResults: [win(new Date('x'))] })), 'invalid_input');
    expectRejected(evaluateSignal(single(), state({ closedResults: [loss(Number.POSITIVE_INFINITY)] })), 'invalid_input');
  });

  const signalFields = ['capital', 'maxLossUsdt', 'feesUsdt', 'fundingRate', 'fundingNotionalUsdt', 'expectedProfitUsdt', 'rewardRisk'];
  for (const field of signalFields) {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      it(`la señal con ${field} = ${bad} se rechaza con invalid_input`, () => {
        expectRejected(evaluateSignal(single({ [field]: bad }), state()), 'invalid_input');
      });
    }
  }

  it('capital de la señal 0 o negativo, o pérdida y costos negativos, se rechazan', () => {
    expectRejected(evaluateSignal(single({ capital: 0 }), state()), 'invalid_input');
    expectRejected(evaluateSignal(single({ capital: -5 }), state()), 'invalid_input');
    expectRejected(evaluateSignal(single({ maxLossUsdt: -0.1 }), state()), 'invalid_input');
    expectRejected(evaluateSignal(single({ feesUsdt: -0.1 }), state()), 'invalid_input');
    expectRejected(evaluateSignal(single({ fundingNotionalUsdt: -1 }), state()), 'invalid_input');
  });

  it('rewardRisk 0 o negativo en una señal single se rechaza como entrada inválida', () => {
    expectRejected(evaluateSignal(single({ rewardRisk: 0 }), state()), 'invalid_input');
    expectRejected(evaluateSignal(single({ rewardRisk: -2 }), state()), 'invalid_input');
  });

  it('un outcome que no es win ni loss se rechaza sin lanzar', () => {
    for (const outcome of ['draw', '', 'WIN', null, undefined, 1]) {
      const closedResults = [{ closedAt: DAY_START + HOUR, outcome } as unknown as ClosedResult];
      expectRejected(evaluateSignal(single(), state({ closedResults })), 'invalid_input');
    }
  });

  it('fechas no válidas (texto ISO, Invalid Date, NaN) en now o closedAt se rechazan sin lanzar', () => {
    const iso = '2026-06-10T12:00:00Z' as unknown as number;
    expectRejected(evaluateSignal(single(), state({ now: iso })), 'invalid_input');
    expectRejected(evaluateSignal(single(), state({ now: new Date(Number.NaN) })), 'invalid_input');
    expectRejected(evaluateSignal(single(), state({ closedResults: [loss(iso)] })), 'invalid_input');
    expectRejected(evaluateSignal(single(), state({ closedResults: [loss(new Date(Number.NaN))] })), 'invalid_input');
    expectRejected(evaluateSignal(single(), state({ closedResults: [loss(Number.NaN)] })), 'invalid_input');
  });

  it('un régimen desconocido en la señal se rechaza con invalid_input, no con regime_doubtful', () => {
    expectRejected(evaluateSignal(single({ regime: 'sideways' }), state()), 'invalid_input');
    expectRejected(evaluateSignal(single({ regime: undefined }), state()), 'invalid_input');
    expectRejected(evaluateSignal(single({ regime: '' }), state()), 'invalid_input');
  });

  it('paused gana sobre una señal inválida: la pausa no la tapa una señal rota', () => {
    expectRejected(evaluateSignal(single({ capital: Number.NaN }), state({ paused: true })), 'paused');
  });

  it('un estado inválido gana sobre paused', () => {
    expectRejected(evaluateSignal(single(), state({ paused: true, openBots: Number.NaN })), 'invalid_input');
  });

  it('una señal con capital NaN y caída 20 a 10 rechaza con stage_drawdown y pause: true', () => {
    const d = evaluateSignal(single({ capital: Number.NaN }), state({ currentCapital: 10 }));
    expect(d).toMatchObject({ ok: false, code: 'stage_drawdown', pause: true });
  });

  it('una señal inválida con el estado normal se rechaza con invalid_input', () => {
    expectRejected(evaluateSignal(single({ capital: Number.NaN }), state()), 'invalid_input');
  });

  it('estado inválido y señal inválida a la vez: invalid_input', () => {
    expectRejected(evaluateSignal(single({ capital: Number.NaN }), state({ openBots: -1 })), 'invalid_input');
  });

  it('una señal inválida con dos pérdidas hoy se rechaza con invalid_input, no con daily_losses', () => {
    const closedResults = [loss(DAY_START + HOUR), loss(DAY_START + 2 * HOUR)];
    expectRejected(evaluateSignal(single({ capital: Number.NaN }), state({ closedResults })), 'invalid_input');
  });

  it('closedResults que no es un arreglo de objetos se rechaza sin lanzar', () => {
    const invalid: unknown[] = [null, undefined, {}, 'loss', 5, [null], [undefined], [5], ['loss']];
    for (const bad of invalid) {
      const closedResults = bad as readonly ClosedResult[];
      expect(() => evaluateSignal(single(), state({ closedResults }))).not.toThrow();
      expectRejected(evaluateSignal(single(), state({ closedResults })), 'invalid_input');
    }
  });

  it('hasStop que no es booleano se rechaza con invalid_input', () => {
    for (const bad of ['yes', 1, undefined]) {
      expectRejected(evaluateSignal(single({ hasStop: bad }), state()), 'invalid_input');
    }
  });

  it('una estrategia fuera de grid, dca y single se rechaza con invalid_input', () => {
    for (const bad of ['x', undefined]) {
      expectRejected(evaluateSignal(single({ strategy: bad }), state()), 'invalid_input');
    }
  });

  it('nunca lanza una excepción con entradas raras', () => {
    expect(() => evaluateSignal(single({ capital: Number.NaN, hasStop: false }), state({ openBots: Number.NaN }))).not.toThrow();
  });
});

describe('summarizeGridPlan y summarizeDcaPlan: planes de $20', () => {
  const sol: SymbolFilters = {
    symbol: 'SOLUSDT',
    tickSize: 0.01,
    tickDecimals: 2,
    stepSize: 0.01,
    stepDecimals: 2,
    minQty: 0.01,
    minNotional: 5,
  };
  const lateral: RegimeReading = {
    raw: 'lateral',
    confirmed: 'lateral',
    values: { close: 150, emaFast: 150, emaSlow: 150, adx: 15, bbWidth: 0.02, bbWidthMedian: 0.03 },
  };
  /** Rango 148-152 con ATR 4: con $20 da 4 grillas de 0,04 SOL (ver el test del plan). */
  const flat: HlcBar[] = Array.from({ length: 60 }, () => ({ high: 152, low: 148, close: 150 }));

  function gridPlan(capital = 20): GridPlan {
    const result = planGridNeutral({ capital, candles: flat, regime: lateral, funding: { lastFundingRate: 0.0001 }, filters: sol });
    if (!result.ok) throw new Error(`rechazo inesperado: ${result.code}`);
    return result;
  }

  /** Entrada 151,59 con ATR ~0,64 y stop 147,10 (ejemplo de capital chico del asesor de DCA). */
  function dcaInput(capital: number, side: 'long' | 'short' = 'long'): DcaInput {
    const candles1h = hourlySeries({ pullbackBars: 6, wick: 0.13 }).map((b) => ({
      openTime: b.openTime,
      open: b.open - 4.26,
      high: b.high - 4.26,
      low: b.low - 4.26,
      close: b.close - 4.26,
    }));
    const long: DcaInput = { regime: 'tendencia_alcista', candles1h, candles4h: flatFourHourSeries(147.59), capital, filters: solFilters };
    return side === 'long'
      ? long
      : { ...long, regime: 'tendencia_bajista', candles1h: mirror(candles1h), candles4h: mirror(long.candles4h) };
  }

  function dcaPlan(capital = 20, risk: RiskConfig = defaultRiskConfig, side: 'long' | 'short' = 'long'): DcaPlan {
    const result = buildDcaPlan(dcaInput(capital, side), undefined, risk);
    if (result.status !== 'plan') throw new Error(`sin plan: ${JSON.stringify(result)}`);
    return result.plan;
  }

  const ctx = (fundingRate: number, regime: Regime = 'lateral') => ({ capital: 20, regime, fundingRate });

  describe('Grid', () => {
    it('arma el resumen con los números hechos a mano (4 grillas de 0,04, paso 1, techo 152)', () => {
      const summary = summarizeGridPlan(gridPlan(), ctx(0.0001));
      expect(summary.strategy).toBe('grid');
      expect(summary).toMatchObject({ capital: 20, regime: 'lateral', hasStop: true, fundingRate: 0.0001 });
      // Ganancia: 0,04 x 1 = 0,04.
      expect(summary.expectedProfitUsdt).toBeCloseTo(0.04, 9);
      // Comisión maker: 0,0002 x 0,04 x (2 x 152 - 1) = 0,002424.
      expect(summary.feesUsdt).toBeCloseTo(0.002424, 9);
      // Funding: la mitad de las 4 órdenes (2), las más caras del lado de arriba: 0,04 x (152+151) = 12,12.
      expect(summary.fundingNotionalUsdt).toBeCloseTo(12.12, 9);
      expect(summary.maxLossUsdt).toBeCloseTo(0.91700624, 6);
    });

    it('el resumen no lleva relación ganancia/riesgo', () => {
      expect('rewardRisk' in summarizeGridPlan(gridPlan(), ctx(0.0001))).toBe(false);
    });

    it('pasa con funding 0,01%', () => {
      expect(evaluateSignal(summarizeGridPlan(gridPlan(), ctx(0.0001)), state())).toEqual({ ok: true });
    });

    it('con funding alto rechaza con cost_to_profit (positivo o negativo)', () => {
      // 0,002424 + 0,001 x 3 x 12,12 = 0,038784 > 0,2 x 0,04 = 0,008.
      expectRejected(evaluateSignal(summarizeGridPlan(gridPlan(), ctx(0.001)), state()), 'cost_to_profit');
      expectRejected(evaluateSignal(summarizeGridPlan(gridPlan(), ctx(-0.001)), state()), 'cost_to_profit');
    });

    it('el borde del funding está en 0,01534% (0,00015 pasa, 0,00016 no)', () => {
      // Límite 0,008 - 0,002424 = 0,005576; / (3 x 12,12) = 0,0001534.
      expect(evaluateSignal(summarizeGridPlan(gridPlan(), ctx(0.00015)), state()).ok).toBe(true);
      expectRejected(evaluateSignal(summarizeGridPlan(gridPlan(), ctx(0.00016)), state()), 'cost_to_profit');
    });

    it('con $20: funding 0,01% pasa (costo 0,00606 = 15,15% de 0,04) y 0,03% rechaza (0,013332 = 33,3%)', () => {
      const pass = summarizeGridPlan(gridPlan(), ctx(0.0001));
      expect((pass.feesUsdt + 0.0001 * 3 * pass.fundingNotionalUsdt) / pass.expectedProfitUsdt).toBeCloseTo(0.1515, 4);
      expect(evaluateSignal(pass, state())).toEqual({ ok: true });
      expectRejected(evaluateSignal(summarizeGridPlan(gridPlan(), ctx(0.0003)), state()), 'cost_to_profit');
    });

    it('el plan de $20 expone los N+1 niveles de piso a techo', () => {
      const plan = gridPlan();
      expect(plan.levels).toHaveLength(plan.grids + 1);
      expect(plan.levels).toEqual([148, 149, 150, 151, 152]);
      expect(plan.levels[0]).toBe(plan.lowerPrice);
      expect(plan.levels.at(-1)).toBe(plan.upperPrice);
    });

    describe('con planes armados a mano (niveles, cantidad y comisión del plan)', () => {
      /** Plan real con los niveles, la cantidad y la comisión cambiados: solo cuentan los campos que lee el resumen. */
      function custom(overrides: Partial<GridPlan>): GridPlan {
        return { ...gridPlan(), ...overrides };
      }

      it('usa la comisión maker del plan, no una de la configuración de riesgo', () => {
        const plan = custom({ makerFeeRate: 0.001 });
        // 0,001 x 0,04 x (2 x 152 - 1) = 0,012120.
        expect(summarizeGridPlan(plan, ctx(0.0001)).feesUsdt).toBeCloseTo(0.01212, 9);
        expect(summarizeGridPlan(plan, ctx(0.0001), withConfig({ takerFeeRate: 0.002 })).feesUsdt).toBeCloseTo(0.01212, 9);
      });

      it('N=5 toma ceil(2,5)=3 órdenes: 2 x (105+104+103) = 624', () => {
        const plan = custom({ grids: 5, levels: [100, 101, 102, 103, 104, 105], upperPrice: 105, lowerPrice: 100, quantityPerGrid: 2 });
        expect(summarizeGridPlan(plan, ctx(0.0001)).fundingNotionalUsdt).toBeCloseTo(624, 9);
      });

      it('gridFundingSideFraction 1 toma las N órdenes: 2 x (101+...+105) = 1030', () => {
        const plan = custom({ grids: 5, levels: [100, 101, 102, 103, 104, 105], upperPrice: 105, lowerPrice: 100, quantityPerGrid: 2 });
        expect(summarizeGridPlan(plan, ctx(0.0001), withConfig({ gridFundingSideFraction: 1 })).fundingNotionalUsdt).toBeCloseTo(1030, 9);
      });

      it('con un tick grande los niveles quedan desparejos: el intervalo mínimo (5) manda la ganancia y la comisión', () => {
        const plan = custom({
          grids: 4,
          levels: [100, 110, 120, 125, 140],
          lowerPrice: 100,
          upperPrice: 140,
          quantityPerGrid: 1,
          makerFeeRate: 0.001,
        });
        const summary = summarizeGridPlan(plan, ctx(0.0001));
        expect(summary.expectedProfitUsdt).toBeCloseTo(5, 9);
        // 0,001 x 1 x (2 x 140 - 5) = 0,275.
        expect(summary.feesUsdt).toBeCloseTo(0.275, 9);
        // 2 órdenes más caras: 140 + 125 = 265.
        expect(summary.fundingNotionalUsdt).toBeCloseTo(265, 9);
      });
    });

    it('un régimen dudoso en el contexto rechaza con regime_doubtful', () => {
      const summary = summarizeGridPlan(gridPlan(), { capital: 20, regime: 'dudoso', fundingRate: 0.0001 });
      expectRejected(evaluateSignal(summary, state()), 'regime_doubtful');
    });
  });

  describe('DCA', () => {
    it('arma el resumen con los números hechos a mano (base 0,05 SOL a 151,67 con $20)', () => {
      const plan = dcaPlan();
      const summary = summarizeDcaPlan(plan, ctx(0.0001, 'tendencia_alcista'));
      expect(summary.strategy).toBe('dca');
      expect(summary).toMatchObject({ capital: 20, regime: 'tendencia_alcista', hasStop: true });
      // Base: 0,05 x 151,67 = 7,5835. Ganancia: 7,5835 x 0,015 = 0,11375.
      expect(summary.expectedProfitUsdt).toBeCloseTo(0.11375, 5);
      // Comisión taker en la entrada y en el TP: 7,5835 x 0,0005 x (2 + 0,015) = 0,007640.
      expect(summary.feesUsdt).toBeCloseTo(0.00764, 5);
      // Funding: base + DCA 1 = 18,1507.
      expect(summary.fundingNotionalUsdt).toBeCloseTo(18.1507, 4);
      expect(summary.maxLossUsdt).toBeCloseTo(0.98085325, 6);
    });

    it('pasa con funding 0,01%', () => {
      const summary = summarizeDcaPlan(dcaPlan(), ctx(0.0001, 'tendencia_alcista'));
      expect(evaluateSignal(summary, state())).toEqual({ ok: true });
    });

    it('con funding alto rechaza con cost_to_profit', () => {
      // 0,00764 + 0,001 x 3 x 18,1507 = 0,062092 > 0,2 x 0,11375 = 0,02275.
      expectRejected(evaluateSignal(summarizeDcaPlan(dcaPlan(), ctx(0.001, 'tendencia_alcista')), state()), 'cost_to_profit');
      expectRejected(evaluateSignal(summarizeDcaPlan(dcaPlan(), ctx(-0.001, 'tendencia_alcista')), state()), 'cost_to_profit');
    });

    it('el resumen no lleva relación ganancia/riesgo y el plan short también pasa con funding 0,01%', () => {
      const summary = summarizeDcaPlan(dcaPlan(20, defaultRiskConfig, 'short'), {
        capital: 20,
        regime: 'tendencia_bajista' as const,
        fundingRate: 0.0001,
      });
      expect('rewardRisk' in summary).toBe(false);
      expect(evaluateSignal(summary, state())).toEqual({ ok: true });
    });

    it('con funding 0,01% el costo es 15,15% de la ganancia (pasa) y con 0,05% rechaza', () => {
      const pass = summarizeDcaPlan(dcaPlan(), ctx(0.0001, 'tendencia_alcista'));
      // (0,00764 + 0,0001 x 3 x 18,1507) / 0,11375 = 0,1150.
      expect((pass.feesUsdt + 0.0001 * 3 * pass.fundingNotionalUsdt) / pass.expectedProfitUsdt).toBeCloseTo(0.115, 3);
      expect(evaluateSignal(pass, state())).toEqual({ ok: true });
      expectRejected(evaluateSignal(summarizeDcaPlan(dcaPlan(), ctx(0.0005, 'tendencia_alcista')), state()), 'cost_to_profit');
    });

    it('usa la comisión taker de la configuración de riesgo que se le pasa', () => {
      const plan = dcaPlan();
      const costly = withConfig({ takerFeeRate: 0.002 });
      const summary = summarizeDcaPlan(plan, ctx(0.0001, 'tendencia_alcista'), costly);
      // 7,5835 x 0,002 x 2,015 = 0,030559.
      expect(summary.feesUsdt).toBeCloseTo(0.030559, 5);
      expectRejected(evaluateSignal(summary, state(), costly), 'cost_to_profit');
    });
  });
});

describe('deslizamiento en la pérdida del peor caso de los planes', () => {
  const sol: SymbolFilters = {
    symbol: 'SOLUSDT',
    tickSize: 0.01,
    tickDecimals: 2,
    stepSize: 0.01,
    stepDecimals: 2,
    minQty: 0.01,
    minNotional: 5,
  };
  const lateral: RegimeReading = {
    raw: 'lateral',
    confirmed: 'lateral',
    values: { close: 150, emaFast: 150, emaSlow: 150, adx: 15, bbWidth: 0.02, bbWidthMedian: 0.03 },
  };
  const flat: HlcBar[] = Array.from({ length: 60 }, () => ({ high: 152, low: 148, close: 150 }));
  const noSlippage = withConfig({ slippageRate: 0 });

  function grid(capital: number, riskConfig: RiskConfig = defaultRiskConfig): GridPlan {
    const result = planGridNeutral({ capital, candles: flat, regime: lateral, funding: { lastFundingRate: 0.0001 }, filters: sol, riskConfig });
    if (!result.ok) throw new Error(`rechazo inesperado: ${result.code}`);
    return result;
  }

  function dcaInput(capital: number, side: 'long' | 'short'): DcaInput {
    const candles1h = hourlySeries({ pullbackBars: 6, wick: 0.13 }).map((b) => ({
      openTime: b.openTime,
      open: b.open - 4.26,
      high: b.high - 4.26,
      low: b.low - 4.26,
      close: b.close - 4.26,
    }));
    const long: DcaInput = { regime: 'tendencia_alcista', candles1h, candles4h: flatFourHourSeries(147.59), capital, filters: solFilters };
    return side === 'long'
      ? long
      : { ...long, regime: 'tendencia_bajista', candles1h: mirror(candles1h), candles4h: mirror(long.candles4h) };
  }

  function dca(capital: number, side: 'long' | 'short', risk: RiskConfig = defaultRiskConfig): DcaPlan | null {
    const result = buildDcaPlan(dcaInput(capital, side), undefined, risk);
    return result.status === 'plan' ? result.plan : null;
  }

  it('Grid con slippageRate 0 vuelve al peor caso de antes (0,9045 con $20)', () => {
    expect(grid(20, noSlippage).maxLossUsdt).toBeCloseTo(0.9045, 3);
  });

  it('Grid con deslizamiento: 0,91700624 con $20, más que sin deslizamiento', () => {
    const slipped = grid(20).maxLossUsdt;
    expect(slipped).toBeCloseTo(0.91700624, 6);
    expect(slipped).toBeGreaterThan(grid(20, noSlippage).maxLossUsdt);
  });

  it('Grid: la pérdida máxima nunca pasa del 5% del capital en un barrido de capitales', () => {
    let plans = 0;
    for (const capital of [20, 30, 45, 50, 80, 100, 250, 500, 1000, 5000, 20000]) {
      const result = planGridNeutral({ capital, candles: flat, regime: lateral, funding: { lastFundingRate: 0.0001 }, filters: sol });
      if (!result.ok) continue;
      plans++;
      expect(result.maxLossUsdt, `capital ${capital}`).toBeLessThanOrEqual(0.05 * capital + 1e-9);
    }
    expect(plans).toBeGreaterThan(5);
  });

  it('Grid: subir slippageRate sube la pérdida o achica la cantidad, y no pasa del 5% con 1% de deslizamiento', () => {
    const big = withConfig({ slippageRate: 0.01 });
    const plan = grid(1000, big);
    expect(plan.maxLossUsdt).toBeLessThanOrEqual(0.05 * 1000 + 1e-9);
    expect(plan.quantityPerGrid).toBeLessThanOrEqual(grid(1000, noSlippage).quantityPerGrid);
  });

  const dcaCapitals = [20, 45, 60, 100, 200, 500, 1000];
  for (const side of ['long', 'short'] as const) {
    it(`DCA ${side}: maxLossUsdt es <= 5% y coincide con el recálculo con el stop con deslizamiento (barrido de capitales)`, () => {
      let plans = 0;
      for (const capital of dcaCapitals) {
        const plan = dca(capital, side);
        if (!plan) continue;
        plans++;
        const stopFill = plan.stopPrice * (1 + (side === 'long' ? -1 : 1) * 0.0005);
        const recomputed = plan.orders.reduce((sum, o) => {
          const quantity = (o.margin * plan.leverage) / o.price;
          return sum + quantity * (Math.abs(o.price - stopFill) + 0.0005 * (o.price + stopFill));
        }, 0);
        expect(plan.maxLossUsdt, `capital ${capital}`).toBeCloseTo(recomputed, 6);
        expect(plan.maxLossUsdt, `capital ${capital}`).toBeLessThanOrEqual(0.05 * capital + 1e-9);
      }
      expect(plans).toBeGreaterThan(3);
    });
  }

  it('DCA con slippageRate 0 vuelve al peor caso de antes (0,99711451 con $20)', () => {
    const plan = dca(20, 'long', noSlippage);
    expect(plan?.maxLossUsdt).toBeCloseTo(0.99711451, 7);
    expect(dca(20, 'long')?.maxLossUsdt).toBeCloseTo(0.98085325, 7);
  });

  it('DCA: la base queda más cara en long y más barata en short que la entrada', () => {
    const long = dca(200, 'long');
    const short = dca(200, 'short');
    expect(long).not.toBeNull();
    expect(short).not.toBeNull();
    expect(long!.orders[0]!.price).toBeGreaterThan(long!.entryPrice);
    expect(short!.orders[0]!.price).toBeLessThan(short!.entryPrice);
    // Sin deslizamiento la base cae justo en la entrada.
    expect(dca(200, 'long', noSlippage)!.orders[0]!.price).toBe(long!.entryPrice);
    expect(dca(200, 'short', noSlippage)!.orders[0]!.price).toBe(short!.entryPrice);
  });

  it('DCA: con $20 la base de 151,59 pasa a 151,67 con el deslizamiento (151,59 x 1,0005 = 151,6658, al tick de arriba)', () => {
    expect(dca(20, 'long')!.orders[0]!.price).toBe(151.67);
  });
});
