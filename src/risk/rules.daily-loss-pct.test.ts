// Prueba la regla de pérdida neta diaria en % (`maxDailyLossPct`, TB-43) de evaluateSignal: límite exacto, día UTC, resultados
// posteriores a `now`, falla cerrada con `invalid_input`, regla apagada sin el campo y la racha de pérdidas (que sigue igual).
// Los números salen a mano: capital al inicio del día 100 USDT y límite 3% = -3 USDT.
import { describe, expect, it } from 'vitest';
import { parseRiskConfig } from '../config/risk.js';
import { evaluateSignal, type ClosedResult, type RiskSignalSummary, type RiskState } from './rules.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const D0 = Date.UTC(2026, 5, 10); // 2026-06-10T00:00:00Z
const NOW = D0 + 12 * HOUR;

const config = parseRiskConfig({ maxDailyLossPct: 0.03, maxConsecutiveLossesPerDay: 10 });

function signal(): RiskSignalSummary {
  return {
    strategy: 'single',
    capital: 100,
    regime: 'lateral',
    hasStop: true,
    maxLossUsdt: 1,
    feesUsdt: 0.01,
    fundingRate: 0.0001,
    fundingNotionalUsdt: 100,
    expectedProfitUsdt: 5,
    rewardRisk: 2.5,
  };
}

function state(closedResults: readonly ClosedResult[], overrides: Partial<RiskState> = {}): RiskState {
  return {
    openBots: 0,
    closedResults,
    stageStartCapital: 100,
    currentCapital: 100,
    dayStartCapital: 100,
    paused: false,
    now: NOW,
    ...overrides,
  };
}

function trade(net: number, closedAt: number): ClosedResult {
  return { closedAt, outcome: net > 0 ? 'win' : 'loss', netPnlUsdt: net };
}

describe('maxDailyLossPct 0.03: el límite', () => {
  it('rechaza con daily_losses cuando el neto del día llega justo a -3% del capital al inicio del día', () => {
    const decision = evaluateSignal(signal(), state([trade(-3, D0 + HOUR)]), config);
    expect(decision).toMatchObject({ ok: false, code: 'daily_losses' });
    if (!decision.ok) expect(decision.reason).toMatch(/3[.,]00%/);
  });

  it('deja pasar un neto de -2,99 (apenas por debajo del límite)', () => {
    expect(evaluateSignal(signal(), state([trade(-2.99, D0 + HOUR)]), config)).toEqual({ ok: true });
  });

  it('rechaza con -3,01 (apenas por encima del límite)', () => {
    expect(evaluateSignal(signal(), state([trade(-3.01, D0 + HOUR)]), config)).toMatchObject({ ok: false, code: 'daily_losses' });
  });

  it('suma los netos del día: -1,5 y -1,5 rechazan; -2 y +1 pasan', () => {
    expect(evaluateSignal(signal(), state([trade(-1.5, D0 + HOUR), trade(-1.5, D0 + 2 * HOUR)]), config)).toMatchObject({
      ok: false,
      code: 'daily_losses',
    });
    expect(evaluateSignal(signal(), state([trade(-2, D0 + HOUR), trade(1, D0 + 2 * HOUR)]), config)).toEqual({ ok: true });
  });

  it('una ganancia compensa: -4 y +1,5 dan -2,5 y pasan', () => {
    expect(evaluateSignal(signal(), state([trade(-4, D0 + HOUR), trade(1.5, D0 + 2 * HOUR)]), config)).toEqual({ ok: true });
  });

  it('el límite se mide contra el capital al inicio del día, no contra el actual', () => {
    // -3 sobre un capital de 200 al inicio del día es 1,5%: pasa. Sobre 100 es 3%: rechaza.
    expect(evaluateSignal(signal(), state([trade(-3, D0 + HOUR)], { dayStartCapital: 200, currentCapital: 197 }), config)).toEqual({ ok: true });
    expect(evaluateSignal(signal(), state([trade(-3, D0 + HOUR)], { dayStartCapital: 100, currentCapital: 197 }), config)).toMatchObject({
      code: 'daily_losses',
    });
  });

  it('sin operaciones en el día no rechaza', () => {
    expect(evaluateSignal(signal(), state([]), config)).toEqual({ ok: true });
  });
});

describe('maxDailyLossPct 0.03: el día UTC', () => {
  it('un cierre a las 23:59:59 de ayer no cuenta hoy', () => {
    expect(evaluateSignal(signal(), state([trade(-5, D0 - 1000)]), config)).toEqual({ ok: true });
  });

  it('un cierre a las 00:00:00 UTC exactas de hoy sí cuenta hoy', () => {
    expect(evaluateSignal(signal(), state([trade(-3, D0)]), config)).toMatchObject({ ok: false, code: 'daily_losses' });
  });

  it('la pérdida del límite rechaza todo el día y a las 00:00 UTC del día siguiente vuelve a abrir', () => {
    const results = [trade(-3, D0 + 20 * HOUR)];
    expect(evaluateSignal(signal(), state(results, { now: D0 + DAY - 1000 }), config)).toMatchObject({ code: 'daily_losses' });
    expect(evaluateSignal(signal(), state(results, { now: D0 + DAY, dayStartCapital: 97 }), config)).toEqual({ ok: true });
  });

  it('ignora los resultados posteriores a now aunque sean del mismo día', () => {
    expect(evaluateSignal(signal(), state([trade(-10, NOW + HOUR)]), config)).toEqual({ ok: true });
  });

  it('un resultado exactamente en now sí cuenta', () => {
    expect(evaluateSignal(signal(), state([trade(-3, NOW)]), config)).toMatchObject({ code: 'daily_losses' });
  });

  it('acepta fechas como Date y como milisegundos', () => {
    const asDate: ClosedResult = { closedAt: new Date(D0 + HOUR), outcome: 'loss', netPnlUsdt: -3 };
    expect(evaluateSignal(signal(), state([asDate]), config)).toMatchObject({ code: 'daily_losses' });
  });
});

describe('maxDailyLossPct 0.03: falla cerrado con invalid_input', () => {
  it('falta dayStartCapital', () => {
    const decision = evaluateSignal(signal(), state([trade(-1, D0 + HOUR)], { dayStartCapital: undefined }), config);
    expect(decision).toMatchObject({ ok: false, code: 'invalid_input' });
  });

  it('falta dayStartCapital aunque no haya cierres hoy', () => {
    expect(evaluateSignal(signal(), state([], { dayStartCapital: undefined }), config)).toMatchObject({ code: 'invalid_input' });
  });

  it.each([
    ['0', 0],
    ['negativo', -100],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('dayStartCapital %s', (_nombre, dayStartCapital) => {
    expect(evaluateSignal(signal(), state([], { dayStartCapital }), config)).toMatchObject({ code: 'invalid_input' });
  });

  it('falta el neto de un resultado del día', () => {
    const noNet: ClosedResult = { closedAt: D0 + HOUR, outcome: 'loss' };
    expect(evaluateSignal(signal(), state([noNet]), config)).toMatchObject({ ok: false, code: 'invalid_input' });
  });

  it('un neto NaN del día', () => {
    expect(evaluateSignal(signal(), state([trade(Number.NaN, D0 + HOUR)]), config)).toMatchObject({ code: 'invalid_input' });
  });

  it('a un resultado de ayer sin neto no le importa: no es del día', () => {
    const oldNoNet: ClosedResult = { closedAt: D0 - HOUR, outcome: 'loss' };
    expect(evaluateSignal(signal(), state([oldNoNet]), config)).toEqual({ ok: true });
  });

  it('a un resultado posterior a now sin neto tampoco', () => {
    const futureNoNet: ClosedResult = { closedAt: NOW + HOUR, outcome: 'loss' };
    expect(evaluateSignal(signal(), state([futureNoNet]), config)).toEqual({ ok: true });
  });
});

describe('sin maxDailyLossPct nada cambia', () => {
  const off = parseRiskConfig({ maxConsecutiveLossesPerDay: 10 });

  it('una pérdida enorme sin neto ni capital del día no rechaza', () => {
    const results: ClosedResult[] = [{ closedAt: D0 + HOUR, outcome: 'loss' }];
    expect(evaluateSignal(signal(), state(results, { dayStartCapital: undefined }), off)).toEqual({ ok: true });
  });

  it('un neto de -50 (50%) tampoco rechaza si la regla está apagada', () => {
    expect(evaluateSignal(signal(), state([trade(-50, D0 + HOUR)]), off)).toEqual({ ok: true });
  });

  it('con la configuración por defecto, un día perdedor sin campos nuevos pasa igual que antes', () => {
    const results: ClosedResult[] = [{ closedAt: D0 + HOUR, outcome: 'loss' }];
    const bare: RiskState = { openBots: 0, closedResults: results, stageStartCapital: 100, currentCapital: 100, paused: false, now: NOW };
    expect(evaluateSignal(signal(), bare)).toEqual({ ok: true });
  });
});

describe('racha de pérdidas con maxDailyLossPct activo', () => {
  const streak3 = parseRiskConfig({ maxDailyLossPct: 0.05, maxConsecutiveLossesPerDay: 3 });

  it('2 pérdidas seguidas pasan y 3 rechazan con daily_losses', () => {
    expect(evaluateSignal(signal(), state([trade(-0.1, D0 + HOUR), trade(-0.1, D0 + 2 * HOUR)]), streak3)).toEqual({ ok: true });
    const three = [trade(-0.1, D0 + HOUR), trade(-0.1, D0 + 2 * HOUR), trade(-0.1, D0 + 3 * HOUR)];
    const decision = evaluateSignal(signal(), state(three), streak3);
    expect(decision).toMatchObject({ ok: false, code: 'daily_losses' });
    if (!decision.ok) expect(decision.reason).toMatch(/3 pérdidas seguidas/);
  });

  it('una ganancia en el medio corta la racha: pérdida, pérdida, ganancia, pérdida pasa', () => {
    const results = [trade(-0.1, D0 + HOUR), trade(-0.1, D0 + 2 * HOUR), trade(0.5, D0 + 3 * HOUR), trade(-0.1, D0 + 4 * HOUR)];
    expect(evaluateSignal(signal(), state(results), streak3)).toEqual({ ok: true });
  });

  it('la racha se ordena por hora de cierre, no por el orden de la lista', () => {
    const results = [trade(-0.1, D0 + 4 * HOUR), trade(0.5, D0 + 3 * HOUR), trade(-0.1, D0 + 2 * HOUR), trade(-0.1, D0 + HOUR)];
    expect(evaluateSignal(signal(), state(results), streak3)).toEqual({ ok: true });
  });

  it('la racha manda primero: con 3 pérdidas rechaza por racha aunque falte dayStartCapital', () => {
    const three = [trade(-0.1, D0 + HOUR), trade(-0.1, D0 + 2 * HOUR), trade(-0.1, D0 + 3 * HOUR)];
    expect(evaluateSignal(signal(), state(three, { dayStartCapital: undefined }), streak3)).toMatchObject({ code: 'daily_losses' });
  });

  it('la racha del día anterior no cuenta hoy', () => {
    const results = [trade(-0.1, D0 - 3 * HOUR), trade(-0.1, D0 - 2 * HOUR), trade(-0.1, D0 - HOUR)];
    expect(evaluateSignal(signal(), state(results), streak3)).toEqual({ ok: true });
  });
});
