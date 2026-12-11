// Prueba el modo `compound` de la cuenta del backtest (TB-43): el capital de las señales es el realizado, `dayStartCapital` (capital
// a las 00:00 UTC del día), `todayResults` con `netPnlUsdt`, la caída del 30% sin pausa, y que `fixed` y `ladder` no ganen campos nuevos.
// Los números esperados están escritos a mano a partir de un capital inicial de 20 USDT.
import { describe, expect, it } from 'vitest';
import { parseRiskConfig } from '../config/risk.js';
import { evaluateSignal, type RiskSignalSummary } from '../risk/rules.js';
import { createAccount, recordClosedTrade, riskStateOf, signalCapital, type Account, type AccountRules } from './account.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const D0 = Date.UTC(2024, 0, 10);

const rules: AccountRules = {
  fixedCapital: 20,
  ladderStages: [{ target: 25 }, { deposit: 15, target: 50 }],
  stageDrawdownPause: 0.3,
};

function close(account: Account, netPnlUsdt: number, closedAt: number): Account {
  return recordClosedTrade(account, { netPnlUsdt, closedAt }, rules);
}

function signal(capital: number): RiskSignalSummary {
  return {
    strategy: 'single',
    capital,
    regime: 'lateral',
    hasStop: true,
    maxLossUsdt: capital * 0.01,
    feesUsdt: 0.01,
    fundingRate: 0.0001,
    fundingNotionalUsdt: 100,
    expectedProfitUsdt: 5,
    rewardRisk: 2.5,
  };
}

describe('compound: capital', () => {
  it('arranca con 20 y sin cierres: capital de señal 20, sin día guardado', () => {
    const account = createAccount('compound', rules, D0);
    expect(account.mode).toBe('compound');
    expect(account.status).toBe('active');
    expect(signalCapital(account)).toBe(20);
    expect(account.dayStart).toBeNull();
    expect(account.todayResults).toEqual([]);
  });

  it('el capital de la señal y el actual son el realizado: 20 - 3 + 5 = 22', () => {
    let account = close(createAccount('compound', rules, D0), -3, D0 + HOUR);
    expect(signalCapital(account)).toBe(17);
    account = close(account, 5, D0 + 2 * HOUR);
    expect(signalCapital(account)).toBe(22);
    const state = riskStateOf(account, 0, D0 + 3 * HOUR);
    expect(state.currentCapital).toBe(22);
    expect(state.stageStartCapital).toBe(22);
    expect(state.paused).toBe(false);
  });

  it('una ganancia no sube de etapa ni da depósitos (sin escalera)', () => {
    const account = close(createAccount('compound', rules, D0), 30, D0 + HOUR);
    expect(account.status).toBe('active');
    expect(account.realizedCapital).toBe(50);
    expect(account.depositsUsdt).toBe(0);
    expect(account.stages).toHaveLength(1);
    expect(signalCapital(account)).toBe(50);
  });
});

describe('compound: dayStartCapital', () => {
  it('con dos cierres el mismo día queda el capital antes del primero: 20, no 19', () => {
    let account = close(createAccount('compound', rules, D0), -1, D0 + HOUR);
    account = close(account, -2, D0 + 2 * HOUR);
    expect(account.realizedCapital).toBe(17);
    const state = riskStateOf(account, 0, D0 + 3 * HOUR);
    expect(state.dayStartCapital).toBe(20);
    expect(state.currentCapital).toBe(17);
  });

  it('en el cambio de día pasa a ser el capital con que terminó el día anterior', () => {
    let account = close(createAccount('compound', rules, D0), -1, D0 + 23 * HOUR); // día 10: 20 -> 19
    account = close(account, -2, D0 + DAY + HOUR); // día 11: 19 -> 17
    expect(riskStateOf(account, 0, D0 + DAY + 2 * HOUR).dayStartCapital).toBe(19);
  });

  it('el día siguiente, antes de cualquier cierre, el capital del inicio del día es el realizado de ayer', () => {
    const account = close(createAccount('compound', rules, D0), -3, D0 + HOUR);
    expect(riskStateOf(account, 0, D0 + HOUR + 1000).dayStartCapital).toBe(20);
    const tomorrow = riskStateOf(account, 0, D0 + DAY + 5 * HOUR);
    expect(tomorrow.dayStartCapital).toBe(17);
    expect(tomorrow.closedResults).toEqual([]);
  });

  it('antes de cualquier cierre el capital del inicio del día es el inicial', () => {
    expect(riskStateOf(createAccount('compound', rules, D0), 0, D0 + HOUR).dayStartCapital).toBe(20);
  });

  it('un cierre a las 00:00 UTC exactas es del día nuevo y su inicio de día es el capital previo', () => {
    let account = close(createAccount('compound', rules, D0), -1, D0 + 10 * HOUR); // 20 -> 19
    account = close(account, -2, D0 + DAY); // 00:00 UTC del día 11: 19 -> 17
    const state = riskStateOf(account, 0, D0 + DAY + HOUR);
    expect(state.dayStartCapital).toBe(19);
    expect(state.closedResults).toEqual([{ closedAt: D0 + DAY, outcome: 'loss', netPnlUsdt: -2 }]);
  });

  it('un cierre a las 23:59:59.999 sigue siendo del día anterior', () => {
    let account = close(createAccount('compound', rules, D0), -1, D0 + 10 * HOUR); // día 10
    account = close(account, -2, D0 + DAY - 1); // todavía día 10
    expect(riskStateOf(account, 0, D0 + DAY - 1).dayStartCapital).toBe(20);
  });
});

describe('compound: resultados del día con neto', () => {
  it('todayResults y closedResults llevan netPnlUsdt y win solo con neto > 0', () => {
    let account = close(createAccount('compound', rules, D0), -1.5, D0 + HOUR);
    account = close(account, 0.5, D0 + 2 * HOUR);
    account = close(account, 0, D0 + 3 * HOUR);
    const expected = [
      { closedAt: D0 + HOUR, outcome: 'loss', netPnlUsdt: -1.5 },
      { closedAt: D0 + 2 * HOUR, outcome: 'win', netPnlUsdt: 0.5 },
      { closedAt: D0 + 3 * HOUR, outcome: 'loss', netPnlUsdt: 0 },
    ];
    expect(account.todayResults).toEqual(expected);
    expect(riskStateOf(account, 0, D0 + 4 * HOUR).closedResults).toEqual(expected);
  });

  it('en un día nuevo solo quedan los resultados de ese día', () => {
    let account = close(createAccount('compound', rules, D0), -1, D0 + HOUR);
    account = close(account, -1, D0 + DAY + HOUR);
    expect(account.todayResults).toEqual([{ closedAt: D0 + DAY + HOUR, outcome: 'loss', netPnlUsdt: -1 }]);
  });

  it('no modifica la cuenta original', () => {
    const original = createAccount('compound', rules, D0);
    close(original, -1, D0 + HOUR);
    expect(original.realizedCapital).toBe(20);
    expect(original.dayStart).toBeNull();
    expect(original.todayResults).toEqual([]);
  });
});

describe('compound con la regla de pérdida diaria de risk/', () => {
  const config3 = { maxDailyLossPct: 0.03, maxConsecutiveLossesPerDay: 10 };

  it('-0,6 sobre 20 al inicio del día (3%) rechaza con daily_losses; -0,59 pasa', () => {
    const config = parseRiskConfig(config3);
    const rejected = close(createAccount('compound', rules, D0), -0.6, D0 + HOUR);
    expect(evaluateSignal(signal(signalCapital(rejected)), riskStateOf(rejected, 0, D0 + 2 * HOUR), config)).toMatchObject({
      ok: false,
      code: 'daily_losses',
    });
    const fine = close(createAccount('compound', rules, D0), -0.59, D0 + HOUR);
    expect(evaluateSignal(signal(signalCapital(fine)), riskStateOf(fine, 0, D0 + 2 * HOUR), config)).toEqual({ ok: true });
  });

  it('al día siguiente la misma cuenta vuelve a poder operar', () => {
    const config = parseRiskConfig(config3);
    const account = close(createAccount('compound', rules, D0), -0.6, D0 + HOUR);
    expect(evaluateSignal(signal(signalCapital(account)), riskStateOf(account, 0, D0 + DAY), config)).toEqual({ ok: true });
  });
});

describe('compound: la caída del 30% no pausa', () => {
  it('con -7 (35%) sigue activa, anota el cierre y evaluateSignal no devuelve stage_drawdown', () => {
    const account = close(createAccount('compound', rules, D0), -7, D0 + HOUR);
    expect(account.status).toBe('active');
    expect(account.realizedCapital).toBe(13);
    expect(account.stageDrawdownWouldPauseAt).toBe(D0 + HOUR);
    const state = riskStateOf(account, 0, D0 + 2 * HOUR);
    expect(state.paused).toBe(false);
    expect(state.stageStartCapital).toBe(state.currentCapital);
    expect(evaluateSignal(signal(signalCapital(account)), state)).toEqual({ ok: true });
  });

  it('anota solo el primer cierre que habría pausado; con 29,95% no anota nada', () => {
    let account = close(createAccount('compound', rules, D0), -7, D0 + HOUR);
    account = close(account, -1, D0 + 2 * HOUR);
    expect(account.stageDrawdownWouldPauseAt).toBe(D0 + HOUR);
    expect(close(createAccount('compound', rules, D0), -5.99, D0 + HOUR).stageDrawdownWouldPauseAt).toBeNull();
    expect(close(createAccount('compound', rules, D0), -6, D0 + HOUR).stageDrawdownWouldPauseAt).toBe(D0 + HOUR);
  });
});

describe('fixed y ladder no ganan campos nuevos', () => {
  it.each(['fixed', 'ladder'] as const)('%s: el RiskState no trae dayStartCapital y los resultados no traen netPnlUsdt', (mode) => {
    const account = close(createAccount(mode, rules, D0), -1, D0 + HOUR);
    expect(account.dayStart).toBeNull();
    const state = riskStateOf(account, 0, D0 + 2 * HOUR);
    expect('dayStartCapital' in state).toBe(false);
    expect(state.closedResults).toStrictEqual([{ closedAt: D0 + HOUR, outcome: 'loss' }]);
    expect(account.todayResults).toStrictEqual([{ closedAt: D0 + HOUR, outcome: 'loss' }]);
  });

  it('fixed sigue con el capital fijo y ladder con el realizado', () => {
    const fixed = close(createAccount('fixed', rules, D0), -3, D0 + HOUR);
    expect(signalCapital(fixed)).toBe(20);
    expect(riskStateOf(fixed, 0, D0 + 2 * HOUR).currentCapital).toBe(20);
    const ladder = close(createAccount('ladder', rules, D0), -3, D0 + HOUR);
    expect(signalCapital(ladder)).toBe(17);
    expect(riskStateOf(ladder, 0, D0 + 2 * HOUR).stageStartCapital).toBe(20);
  });
});
