// Prueba la cuenta simulada del backtest (TB-16): corrida fija (sin pausa, solo se anota cuándo habría pausado), escalera (sube de etapa
// con el depósito, llega a la meta, pausa), pérdidas del día por día UTC y que `win` sea solo neto > 0. Los números esperados están
// escritos a mano a partir de la escalera del diseño ($20 -> meta $25 -> +$15 -> meta $50).
import { describe, expect, it } from 'vitest';
import {
  createAccount,
  pauseAccount,
  recordClosedTrade,
  riskStateOf,
  signalCapital,
  type Account,
  type AccountRules,
} from './account.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const D0 = Date.UTC(2024, 0, 10); // 2024-01-10T00:00:00Z

const rules: AccountRules = {
  fixedCapital: 20,
  ladderStages: [{ target: 25 }, { deposit: 15, target: 50 }],
  stageDrawdownPause: 0.3,
};

function close(account: Account, netPnlUsdt: number, closedAt: number): Account {
  return recordClosedTrade(account, { netPnlUsdt, closedAt }, rules);
}

describe('corrida fija', () => {
  it('arranca con el capital fijo y sin estado de riesgo', () => {
    const account = createAccount('fixed', rules, D0);
    expect(account.status).toBe('active');
    expect(account.realizedCapital).toBe(20);
    expect(signalCapital(account)).toBe(20);
    expect(account.depositsUsdt).toBe(0);
    expect(account.stageDrawdownWouldPauseAt).toBeNull();
    expect(account.stages).toEqual([{ stage: 1, start: D0, startCapital: 20 }]);
  });

  it('una caída del 35% no pausa: anota el cierre y el capital de las señales sigue en $20', () => {
    let account = createAccount('fixed', rules, D0);
    account = close(account, -7, D0 + HOUR);
    expect(account.status).toBe('active');
    expect(account.realizedCapital).toBe(13);
    expect(account.stageDrawdownWouldPauseAt).toBe(D0 + HOUR);
    expect(signalCapital(account)).toBe(20);
    const state = riskStateOf(account, 0, D0 + 2 * HOUR);
    expect(state.paused).toBe(false);
    expect(state.currentCapital).toBe(20); // en la fija el drawdown de risk/ no se puede disparar
    expect(state.stageStartCapital).toBe(20);
  });

  it('anota solo el primer cierre que habría pausado', () => {
    let account = createAccount('fixed', rules, D0);
    account = close(account, -7, D0 + HOUR);
    account = close(account, -1, D0 + 2 * HOUR);
    expect(account.stageDrawdownWouldPauseAt).toBe(D0 + HOUR);
  });

  it('con exactamente 30% de caída ya habría pausado; con 29,95% no', () => {
    expect(close(createAccount('fixed', rules, D0), -6, D0 + HOUR).stageDrawdownWouldPauseAt).toBe(D0 + HOUR);
    expect(close(createAccount('fixed', rules, D0), -5.99, D0 + HOUR).stageDrawdownWouldPauseAt).toBeNull();
  });

  it('una ganancia no sube de etapa ni da depósitos', () => {
    const account = close(createAccount('fixed', rules, D0), 30, D0 + HOUR);
    expect(account.status).toBe('active');
    expect(account.realizedCapital).toBe(50);
    expect(account.depositsUsdt).toBe(0);
    expect(signalCapital(account)).toBe(20);
    expect(account.stages).toHaveLength(1);
  });
});

describe('escalera', () => {
  it('un neto de $5 llega a la meta de $25: sube a la etapa 2 con +$15 de depósito', () => {
    const account = close(createAccount('ladder', rules, D0), 5, D0 + HOUR);
    expect(account.status).toBe('active');
    expect(account.stageIndex).toBe(1);
    expect(account.realizedCapital).toBe(40);
    expect(account.depositsUsdt).toBe(15);
    expect(signalCapital(account)).toBe(40);
    expect(account.stages).toEqual([
      { stage: 1, start: D0, startCapital: 20, end: D0 + HOUR, endCapital: 25 },
      { stage: 2, start: D0 + HOUR, startCapital: 40 },
    ]);
  });

  it('con $4,99 todavía no sube de etapa', () => {
    const account = close(createAccount('ladder', rules, D0), 4.99, D0 + HOUR);
    expect(account.stageIndex).toBe(0);
    expect(account.depositsUsdt).toBe(0);
    expect(signalCapital(account)).toBeCloseTo(24.99, 9); // el capital realizado actual
  });

  it('el capital de las señales es el realizado actual en la escalera ($20 - $3 = $17) y $20 fijo en la corrida fija', () => {
    const ladder = close(createAccount('ladder', rules, D0), -3, D0 + HOUR);
    expect(signalCapital(ladder)).toBe(17);
    expect(ladder.stageStartCapital).toBe(20); // el inicio de la etapa sigue siendo $20 para stage_drawdown
    expect(riskStateOf(ladder, 0, D0 + 2 * HOUR).stageStartCapital).toBe(20);
    const fixed = close(createAccount('fixed', rules, D0), -3, D0 + HOUR);
    expect(signalCapital(fixed)).toBe(20);
  });

  it('en la etapa 2, llegar a $50 termina en goal_reached', () => {
    let account = close(createAccount('ladder', rules, D0), 5, D0 + HOUR);
    account = close(account, 10, D0 + 2 * HOUR);
    expect(account.status).toBe('goal_reached');
    expect(account.realizedCapital).toBe(50);
    expect(account.stages[1]).toEqual({ stage: 2, start: D0 + HOUR, startCapital: 40, end: D0 + 2 * HOUR, endCapital: 50 });
  });

  it('una ganancia enorme recorre las dos metas de una vez', () => {
    const account = close(createAccount('ladder', rules, D0), 40, D0 + HOUR);
    expect(account.status).toBe('goal_reached');
    expect(account.depositsUsdt).toBe(15);
    expect(account.realizedCapital).toBe(75);
  });

  it('con una sola etapa, llegar a su meta termina la corrida sin depósito', () => {
    const single: AccountRules = { ...rules, ladderStages: [{ target: 25 }] };
    const account = recordClosedTrade(createAccount('ladder', single, D0), { netPnlUsdt: 5, closedAt: D0 + HOUR }, single);
    expect(account.status).toBe('goal_reached');
    expect(account.depositsUsdt).toBe(0);
  });

  it('el estado de riesgo usa el capital realizado y el inicio de la etapa', () => {
    const account = close(createAccount('ladder', rules, D0), -3, D0 + HOUR);
    const state = riskStateOf(account, 1, D0 + 2 * HOUR);
    expect(state.currentCapital).toBe(17);
    expect(state.stageStartCapital).toBe(20);
    expect(state.openBots).toBe(1);
    expect(state.now).toBe(D0 + 2 * HOUR);
    expect(state.paused).toBe(false);
  });

  it('pauseAccount deja la cuenta en pausa y una ganancia posterior ya no sube de etapa', () => {
    let account = pauseAccount(createAccount('ladder', rules, D0));
    expect(account.status).toBe('paused');
    account = close(account, 10, D0 + HOUR);
    expect(account.status).toBe('paused');
    expect(account.stageIndex).toBe(0);
    expect(account.depositsUsdt).toBe(0);
  });

  it('no modifica la cuenta original', () => {
    const original = createAccount('ladder', rules, D0);
    close(original, 5, D0 + HOUR);
    expect(original.stageIndex).toBe(0);
    expect(original.realizedCapital).toBe(20);
    expect(original.todayResults).toEqual([]);
  });
});

describe('pérdidas del día (daily_losses)', () => {
  it('cuenta los resultados del mismo día UTC y no los del día anterior', () => {
    let account = createAccount('fixed', rules, D0);
    account = close(account, -1, D0 + 23 * HOUR); // 23:00 del día 10
    account = close(account, -1, D0 + DAY + HOUR); // 01:00 del día 11
    const day11 = riskStateOf(account, 0, D0 + DAY + 2 * HOUR);
    expect(day11.closedResults).toEqual([{ closedAt: D0 + DAY + HOUR, outcome: 'loss' }]);
    const sameDay = close(createAccount('fixed', rules, D0), -1, D0 + 23 * HOUR);
    expect(riskStateOf(sameDay, 0, D0 + 23 * HOUR + 1000).closedResults).toEqual([{ closedAt: D0 + 23 * HOUR, outcome: 'loss' }]);
  });

  it('el límite del día es la medianoche UTC: 23:59:59 es del día 10 y 00:00:00 del 11', () => {
    let account = createAccount('fixed', rules, D0);
    account = close(account, -1, D0 + DAY - 1000);
    expect(riskStateOf(account, 0, D0 + DAY - 500).closedResults).toHaveLength(1);
    expect(riskStateOf(account, 0, D0 + DAY).closedResults).toHaveLength(0);
  });

  it('un día sin cierres no tiene resultados', () => {
    const account = close(createAccount('fixed', rules, D0), -1, D0 + HOUR);
    expect(riskStateOf(account, 0, D0 + 3 * DAY).closedResults).toEqual([]);
  });

  it('win solo con neto mayor que 0: neto 0 y neto negativo son loss', () => {
    let account = createAccount('fixed', rules, D0);
    account = close(account, 0.0001, D0 + HOUR);
    account = close(account, 0, D0 + 2 * HOUR);
    account = close(account, -0.0001, D0 + 3 * HOUR);
    expect(riskStateOf(account, 0, D0 + 4 * HOUR).closedResults.map((r) => r.outcome)).toEqual(['win', 'loss', 'loss']);
  });
});
