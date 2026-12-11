// Estado de la cuenta simulada del backtest (TB-16): arma el `RiskState` que espera `evaluateSignal` y lleva el capital, la escalera
// de metas y las pérdidas del día. Reductor puro: no duplica ninguna regla de `risk/`, solo guarda lo que en vivo guardaría `tracking/`.
// Montos en USDT como número; fechas en ms UTC. Ver docs/design/TB-16-backtest.md, sección 5.
import type { LadderStage } from '../config/backtest.js';
import type { ClosedResult, RiskState } from '../risk/rules.js';

const MS_PER_DAY = 86_400_000;

/**
 * `fixed`: `fixedCapital` todo el período, sin pausa por drawdown. `ladder`: la escalera de `ladderStages`, con pausa por drawdown de la etapa.
 * `compound` (TB-43): arranca en `fixedCapital` y el capital de cada plan es el realizado, sin escalera ni pausa; el `RiskState` lleva
 * `dayStartCapital` y los resultados del día con su neto, para la regla de pérdida diaria en %.
 */
export type CapitalMode = 'fixed' | 'ladder' | 'compound';

/** Reglas de la cuenta: salen de `BacktestConfig` y `RiskConfig`. */
export interface AccountRules {
  fixedCapital: number;
  ladderStages: readonly LadderStage[];
  /** Caída respecto del inicio de la etapa (fracción) que pausa (`risk.stageDrawdownPause`). */
  stageDrawdownPause: number;
}

/** Una etapa de la escalera. `end` y `endCapital` faltan mientras la etapa sigue abierta. */
export interface StageRecord {
  /** Desde 1. */
  stage: number;
  start: number;
  startCapital: number;
  end?: number;
  /** Capital realizado al terminar la etapa, antes del depósito de la siguiente. */
  endCapital?: number;
}

/** Estado de la cuenta. Se reemplaza entero en cada operación cerrada. */
export interface Account {
  mode: CapitalMode;
  status: 'active' | 'paused' | 'goal_reached';
  /** Índice de la etapa actual en `ladderStages` (siempre 0 en la corrida fija). */
  stageIndex: number;
  /** Capital al inicio de la etapa (para `stage_drawdown`). Los planes de la escalera usan `realizedCapital` (ver `signalCapital`). */
  stageStartCapital: number;
  /** Capital inicial más el neto de las operaciones cerradas más los depósitos. */
  realizedCapital: number;
  /** Depósitos acumulados (no son ganancia: el patrimonio de las métricas los descuenta). */
  depositsUsdt: number;
  /** Resultados de las operaciones cerradas en el día UTC del último cierre. */
  todayResults: readonly ClosedResult[];
  stages: readonly StageRecord[];
  /** Corrida fija: primer cierre en que el capital realizado habría disparado la pausa por drawdown. `null` si nunca. */
  stageDrawdownWouldPauseAt: number | null;
  /** Solo `compound`: día UTC (días desde 1970) del último cierre y capital realizado a las 00:00 UTC de ese día. `null` hasta el primer cierre. */
  dayStart: { day: number; capital: number } | null;
}

/** Cuenta nueva con `fixedCapital`, sin operaciones ni estado de riesgo. */
export function createAccount(mode: CapitalMode, rules: AccountRules, startedAt: number): Account {
  return {
    mode,
    status: 'active',
    stageIndex: 0,
    stageStartCapital: rules.fixedCapital,
    realizedCapital: rules.fixedCapital,
    depositsUsdt: 0,
    todayResults: [],
    stages: [{ stage: 1, start: startedAt, startCapital: rules.fixedCapital }],
    stageDrawdownWouldPauseAt: null,
    dayStart: null,
  };
}

/**
 * Capital con el que se arma el plan de una señal. Corrida fija: siempre `fixedCapital`. Compuesto y escalera: el capital realizado actual
 * (el mismo que `currentCapital` del `RiskState`), porque en vivo el CEO arma el bot con el capital que tiene; si se usara el del
 * inicio de la etapa, tras cualquier pérdida `risk/` rechazaría todo por `worst_case_loss` y la escalera quedaría trabada.
 */
export function signalCapital(account: Account): number {
  return account.mode === 'fixed' ? account.stageStartCapital : account.realizedCapital;
}

/** Capital realizado a las 00:00 UTC del día `today`: el guardado si el último cierre fue ese día; si no, el actual. */
function dayStartCapitalOf(account: Account, today: number): number {
  return account.dayStart?.day === today ? account.dayStart.capital : account.realizedCapital;
}

/**
 * El `RiskState` de `evaluateSignal` en `now` (el cierre de la vela que se evalúa). `openBots` cuenta los bots abiertos más las
 * entradas programadas. En la corrida fija el capital es constante (la pausa por drawdown no se puede disparar); en la escalera,
 * `paused` siempre es `false`: la pausa la registra el motor al recibir `pause: true` y no vuelve a evaluar señales.
 */
export function riskStateOf(account: Account, openBots: number, now: number): RiskState {
  const today = Math.floor(now / MS_PER_DAY);
  const currentCapital = account.mode === 'fixed' ? account.stageStartCapital : account.realizedCapital;
  if (account.mode === 'compound') {
    // El capital de la etapa es el realizado: `stage_drawdown` nunca corta la corrida (la caída se anota en `stageDrawdownWouldPauseAt`).
    return {
      openBots,
      closedResults: account.todayResults.filter((r) => Math.floor(Number(r.closedAt) / MS_PER_DAY) === today),
      stageStartCapital: account.realizedCapital,
      currentCapital,
      dayStartCapital: dayStartCapitalOf(account, today),
      paused: false,
      now,
    };
  }
  return {
    openBots,
    closedResults: account.todayResults.filter((r) => Math.floor(Number(r.closedAt) / MS_PER_DAY) === today),
    stageStartCapital: account.stageStartCapital,
    currentCapital,
    paused: false,
    now,
  };
}

/** Marca la cuenta en pausa (escalera, `stage_drawdown`): no se toman más señales. */
export function pauseAccount(account: Account): Account {
  return { ...account, status: 'paused' };
}

/** Sube de etapa mientras el capital realizado alcance la meta; en la última etapa, `goal_reached`. */
function advanceStages(account: Account, rules: AccountRules, at: number): Account {
  let current = account;
  for (;;) {
    const stage = rules.ladderStages[current.stageIndex];
    if (stage === undefined || current.realizedCapital < stage.target) return current;
    const closed = current.stages.map((s, i) =>
      i === current.stages.length - 1 ? { ...s, end: at, endCapital: current.realizedCapital } : s,
    );
    const next = rules.ladderStages[current.stageIndex + 1];
    if (next === undefined) return { ...current, status: 'goal_reached', stages: closed };
    const deposit = next.deposit ?? 0;
    const startCapital = current.realizedCapital + deposit;
    current = {
      ...current,
      stageIndex: current.stageIndex + 1,
      stageStartCapital: startCapital,
      realizedCapital: startCapital,
      depositsUsdt: current.depositsUsdt + deposit,
      stages: [...closed, { stage: current.stageIndex + 2, start: at, startCapital }],
    };
  }
}

/**
 * Registra una operación cerrada: suma el neto al capital realizado, guarda el resultado del día UTC (`win` si el neto > 0) y, en la
 * escalera, sube de etapa o llega a la meta. En la corrida fija anota la primera vez que la caída habría pausado.
 */
export function recordClosedTrade(account: Account, trade: { netPnlUsdt: number; closedAt: number }, rules: AccountRules): Account {
  const day = Math.floor(trade.closedAt / MS_PER_DAY);
  const outcome = trade.netPnlUsdt > 0 ? 'win' : 'loss';
  const compound = account.mode === 'compound';
  const result: ClosedResult = compound
    ? { closedAt: trade.closedAt, outcome, netPnlUsdt: trade.netPnlUsdt }
    : { closedAt: trade.closedAt, outcome };
  const updated: Account = {
    ...account,
    realizedCapital: account.realizedCapital + trade.netPnlUsdt,
    dayStart: compound && account.dayStart?.day !== day ? { day, capital: account.realizedCapital } : account.dayStart,
    todayResults: [...account.todayResults.filter((r) => Math.floor(Number(r.closedAt) / MS_PER_DAY) === day), result],
  };
  if (account.mode === 'ladder') return account.status === 'active' ? advanceStages(updated, rules, trade.closedAt) : updated;
  const drawdown = (rules.fixedCapital - updated.realizedCapital) / rules.fixedCapital;
  if (updated.stageDrawdownWouldPauseAt === null && drawdown >= rules.stageDrawdownPause) {
    return { ...updated, stageDrawdownWouldPauseAt: trade.closedAt };
  }
  return updated;
}
