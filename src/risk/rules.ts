// Reglas de rechazo y límites diarios (TB-12, docs/risk-and-goals.md). Funciones puras: el estado, la señal y la
// hora (`now`) entran como datos; sin red, base, reloj del sistema ni logs. El registro del rechazo le toca a quien llama.
import { defaultRiskConfig, type RiskConfig } from '../config/risk.js';
import { at } from '../indicators/guards.js';
import type { Regime } from '../regime/detector.js';
import type { DcaPlan } from '../strategies/dca/types.js';
import type { GridPlan } from '../strategies/grid-neutral/plan.js';

/** Códigos estables de rechazo. */
export type RuleRejectionCode =
  | 'invalid_input'
  | 'paused'
  | 'stage_drawdown'
  | 'daily_losses'
  | 'max_open_bots'
  | 'no_stop'
  | 'regime_doubtful'
  | 'worst_case_loss'
  | 'reward_risk'
  | 'cost_to_profit';

/**
 * Resultado de evaluar una señal: pasa, o se rechaza con código estable y motivo en español.
 * `stage_drawdown` lleva `pause: true`: quien llama (tracking/) tiene que persistir `paused = true`, porque la
 * función es pura y no recuerda nada; si el capital se recupera, la pausa sigue hasta que el CEO la pone en `false`.
 */
export type RiskDecision =
  | { ok: true }
  | { ok: false; code: Exclude<RuleRejectionCode, 'stage_drawdown'>; reason: string }
  | { ok: false; code: 'stage_drawdown'; reason: string; pause: true };

/** Resultado de una operación cerrada. */
export interface ClosedResult {
  /** Momento del cierre: `Date` o milisegundos UTC. */
  closedAt: Date | number;
  outcome: 'win' | 'loss';
}

/** Estado de la cuenta que miran las reglas. Montos en USDT. */
export interface RiskState {
  /** Bots abiertos ahora. */
  openBots: number;
  /** Operaciones cerradas recientes (cualquier orden). Se cuentan solo las del día UTC de `now`. */
  closedResults: readonly ClosedResult[];
  /** Capital al inicio de la etapa. */
  stageStartCapital: number;
  /** Capital actual. */
  currentCapital: number;
  /** Pausa total. Se pone en `true` al recibir `pause: true` de `evaluateSignal`; solo el CEO lo vuelve a `false`. */
  paused: boolean;
  /** Ahora, como dato (`Date` o milisegundos UTC): las reglas no leen el reloj del sistema. */
  now: Date | number;
}

/** Campos comunes del resumen de una señal. Montos en USDT; tasas como fracción. */
interface SignalSummaryBase {
  /** Capital de la etapa con el que se armó el plan. */
  capital: number;
  /** Régimen confirmado con el que se armó. */
  regime: Regime;
  hasStop: boolean;
  /** Pérdida del peor caso, con comisiones y deslizamiento. */
  maxLossUsdt: number;
  /** Comisiones del escenario de referencia (ver cada adaptador). */
  feesUsdt: number;
  /** Funding actual del par (fracción por cobro; se usa su valor absoluto). */
  fundingRate: number;
  /** Notional de la exposición probable, sobre el que se estima el funding (ver cada adaptador). */
  fundingNotionalUsdt: number;
  /** Ganancia bruta esperada del escenario de referencia. */
  expectedProfitUsdt: number;
}

/**
 * Lo que las reglas necesitan saber de una señal. `grid` y `dca` no llevan relación ganancia/riesgo (no se les
 * aplica `minRewardRisk`); `single` es una señal con un solo take profit y stop.
 */
export type RiskSignalSummary =
  | (SignalSummaryBase & { strategy: 'grid' | 'dca' })
  | (SignalSummaryBase & { strategy: 'single'; rewardRisk: number });

/** Datos de la señal que el plan no trae. */
export interface SummaryContext {
  capital: number;
  regime: Regime;
  /** `lastFundingRate` actual del par. */
  fundingRate: number;
}

const MS_PER_DAY = 86_400_000;
const STRATEGIES: readonly RiskSignalSummary['strategy'][] = ['grid', 'dca', 'single'];
const REGIMES: readonly Regime[] = ['lateral', 'tendencia_alcista', 'tendencia_bajista', 'dudoso'];
/** Tolerancia para no rechazar por error de coma flotante en el borde de un límite. */
const EPSILON = 1e-9;

function reject(code: Exclude<RuleRejectionCode, 'stage_drawdown'>, reason: string): RiskDecision {
  return { ok: false, code, reason };
}

/** Milisegundos UTC; NaN si no es un `Date` válido (un texto o un tipo raro no lanza: lo ve `validateState`). */
function toMs(time: Date | number): number {
  return time instanceof Date ? time.getTime() : time;
}

function isFiniteAtLeast(value: number, min: number): boolean {
  return Number.isFinite(value) && value >= min;
}

function pct(fraction: number): string {
  return `${(fraction * 100).toFixed(2)}%`;
}

/** Lista de resultados bien formada: un arreglo de objetos con fecha válida y `win` o `loss`. */
function isValidResults(results: unknown): boolean {
  return (
    Array.isArray(results) &&
    results.every((r: unknown) => {
      if (typeof r !== 'object' || r === null) return false;
      const { closedAt, outcome } = r as Partial<ClosedResult>;
      return closedAt !== undefined && Number.isFinite(toMs(closedAt)) && (outcome === 'win' || outcome === 'loss');
    })
  );
}

function validateState(state: RiskState): RiskDecision | null {
  const ok =
    Number.isInteger(state.openBots) &&
    state.openBots >= 0 &&
    Number.isFinite(state.stageStartCapital) &&
    state.stageStartCapital > 0 &&
    isFiniteAtLeast(state.currentCapital, 0) &&
    Number.isFinite(toMs(state.now)) &&
    isValidResults(state.closedResults);
  return ok ? null : reject('invalid_input', 'El estado de la cuenta tiene valores no válidos (bots abiertos, capital, hora, fechas o resultado de las operaciones cerradas).');
}

function validateSignal(signal: RiskSignalSummary): RiskDecision | null {
  const numbersOk =
    typeof signal.hasStop === 'boolean' &&
    STRATEGIES.includes(signal.strategy) &&
    REGIMES.includes(signal.regime) &&
    Number.isFinite(signal.capital) &&
    signal.capital > 0 &&
    isFiniteAtLeast(signal.maxLossUsdt, 0) &&
    isFiniteAtLeast(signal.feesUsdt, 0) &&
    Number.isFinite(signal.fundingRate) &&
    isFiniteAtLeast(signal.fundingNotionalUsdt, 0) &&
    Number.isFinite(signal.expectedProfitUsdt);
  const rewardRiskOk = signal.strategy !== 'single' || (Number.isFinite(signal.rewardRisk) && signal.rewardRisk > 0);
  return numbersOk && rewardRiskOk ? null : reject('invalid_input', 'La señal tiene valores no válidos (régimen, capital, pérdida, costos, funding o ganancia).');
}

/** Pausa total: el flag manda; la caída de la etapa la dispara (`pause: true`) y el CEO es quien la levanta. */
function checkPause(state: RiskState, config: RiskConfig): RiskDecision | null {
  if (state.paused) return reject('paused', 'El bot está en pausa: solo el CEO la levanta.');
  const drawdown = (state.stageStartCapital - state.currentCapital) / state.stageStartCapital;
  if (drawdown >= config.stageDrawdownPause - EPSILON) {
    return {
      ok: false,
      code: 'stage_drawdown',
      reason: `El capital cayó ${pct(drawdown)} desde el inicio de la etapa (límite ${pct(config.stageDrawdownPause)}): pausa total hasta que el CEO la levante.`,
      pause: true,
    };
  }
  return null;
}

/** Racha más larga de pérdidas seguidas entre los resultados del día UTC de `now` (sin los posteriores a `now`), en orden de cierre. */
function longestLossStreakToday(state: RiskState): number {
  const now = toMs(state.now);
  const today = Math.floor(now / MS_PER_DAY);
  const results = state.closedResults
    .filter((r) => toMs(r.closedAt) <= now && Math.floor(toMs(r.closedAt) / MS_PER_DAY) === today)
    .sort((a, b) => toMs(a.closedAt) - toMs(b.closedAt));
  let streak = 0;
  let longest = 0;
  for (const r of results) {
    streak = r.outcome === 'loss' ? streak + 1 : 0;
    longest = Math.max(longest, streak);
  }
  return longest;
}

function checkDailyLosses(state: RiskState, config: RiskConfig): RiskDecision | null {
  if (longestLossStreakToday(state) < config.maxConsecutiveLossesPerDay) return null;
  return reject(
    'daily_losses',
    `Hubo ${config.maxConsecutiveLossesPerDay} pérdidas seguidas hoy (día UTC): no hay más señales hasta el día siguiente.`,
  );
}

function checkOpenBots(state: RiskState, config: RiskConfig): RiskDecision | null {
  const allowed =
    state.currentCapital < config.openBotsCapitalThreshold
      ? config.maxOpenBotsBelowThreshold
      : config.maxOpenBotsAboveThreshold;
  if (state.openBots < allowed) return null;
  return reject(
    'max_open_bots',
    `Ya hay ${state.openBots} bot(s) abierto(s) y con ${state.currentCapital} USDT de capital el máximo es ${allowed}.`,
  );
}

/** Funding estimado: |tasa| × cobros estimados × notional de referencia. */
function estimatedFunding(signal: RiskSignalSummary, config: RiskConfig): number {
  return Math.abs(signal.fundingRate) * config.fundingPeriodsEstimate * signal.fundingNotionalUsdt;
}

function checkSignal(signal: RiskSignalSummary, state: RiskState, config: RiskConfig): RiskDecision | null {
  if (!signal.hasStop) return reject('no_stop', 'La señal no tiene stop loss: ninguna señal sale sin stop.');
  if (signal.regime === 'dudoso') return reject('regime_doubtful', 'El régimen es dudoso: no se emiten señales.');

  // El plan pudo armarse con un capital viejo: el tope se mide contra el menor entre ese y el actual.
  const lossLimit = Math.min(signal.capital, state.currentCapital) * config.maxWorstCaseLossPct;
  if (signal.maxLossUsdt > lossLimit + EPSILON) {
    return reject(
      'worst_case_loss',
      `La pérdida máxima del peor caso (${signal.maxLossUsdt} USDT) supera el ${pct(config.maxWorstCaseLossPct)} del capital (${lossLimit} USDT).`,
    );
  }
  if (signal.strategy === 'single' && signal.rewardRisk < config.minRewardRisk - EPSILON) {
    return reject(
      'reward_risk',
      `La relación ganancia/riesgo (${signal.rewardRisk.toFixed(2)}) es menor que el mínimo (${config.minRewardRisk}).`,
    );
  }

  const cost = signal.feesUsdt + estimatedFunding(signal, config);
  if (signal.expectedProfitUsdt <= 0 || cost > signal.expectedProfitUsdt * config.maxCostToProfitRatio + EPSILON) {
    return reject(
      'cost_to_profit',
      `Comisiones + funding (${cost.toFixed(4)} USDT) superan el ${pct(config.maxCostToProfitRatio)} de la ganancia esperada (${signal.expectedProfitUsdt.toFixed(4)} USDT).`,
    );
  }
  return null;
}

/**
 * Evalúa una señal contra las reglas de rechazo y los límites diarios. Orden: estado inválido, pausa y caída de
 * la etapa (antes de mirar la señal, para que una señal inválida no tape la pausa), señal inválida, pérdidas del día,
 * bots abiertos y después la señal (stop, régimen, pérdida del peor caso, relación ganancia/riesgo, costos). Devuelve el primer rechazo; no escribe en la base ni registra nada.
 */
export function evaluateSignal(
  signal: RiskSignalSummary,
  state: RiskState,
  config: RiskConfig = defaultRiskConfig,
): RiskDecision {
  const invalidState = validateState(state);
  if (invalidState) return invalidState;
  const paused = checkPause(state, config);
  if (paused) return paused;
  const invalidSignal = validateSignal(signal);
  if (invalidSignal) return invalidSignal;
  return (
    checkDailyLosses(state, config) ??
    checkOpenBots(state, config) ??
    checkSignal(signal, state, config) ?? { ok: true }
  );
}

/**
 * Resumen de un plan de Grid. Escenario de referencia: la grilla de menor ganancia, la de intervalo más chico entre
 * los niveles ya redondeados al tick (`plan.levels`), comprada en `techo - intervalo` y vendida en `techo`.
 *
 * - Ganancia bruta: cantidad × intervalo mínimo.
 * - Comisiones: maker de ida y vuelta con `plan.makerFeeRate` (la del plan, una sola fuente):
 *   `maker × cantidad × ((techo - intervalo) + techo)`.
 * - Funding: exposición probable, la mitad de las órdenes de un lado llenas (`gridFundingSideFraction`, hacia arriba)
 *   en el lado de mayor notional, el de arriba: las `ceil(N × fracción)` órdenes más caras de los niveles
 *   `1..N` (las que más pesan; se supone que son las llenas, lo conservador). `fundingNotionalUsdt` = cantidad × su suma.
 * - `maxLossUsdt` ya incluye comisiones y deslizamiento.
 */
export function summarizeGridPlan(
  plan: GridPlan,
  context: SummaryContext,
  risk: RiskConfig = defaultRiskConfig,
): RiskSignalSummary {
  const { quantityPerGrid: quantity, levels, upperPrice, grids } = plan;
  const minInterval = Math.min(...levels.slice(1).map((level, k) => level - at(levels, k)));
  const filled = Math.ceil(grids * risk.gridFundingSideFraction);
  const exposedLevels = levels.slice(1).sort((a, b) => b - a).slice(0, filled);
  return {
    strategy: 'grid',
    ...context,
    hasStop: plan.stopBottomPrice > 0 && plan.stopTopPrice > 0,
    maxLossUsdt: plan.maxLossUsdt,
    feesUsdt: plan.makerFeeRate * quantity * (2 * upperPrice - minInterval),
    fundingNotionalUsdt: quantity * exposedLevels.reduce((sum, level) => sum + level, 0),
    expectedProfitUsdt: quantity * minInterval,
  };
}

/**
 * Resumen de un plan de DCA. Escenario de referencia: se llena solo la orden base y toca el take profit.
 *
 * - Ganancia bruta: notional de la base × `takeProfitTarget` (el take profit se mide sobre el precio promedio).
 * - Comisiones: taker en la entrada a mercado y taker en el take profit (`takerFeeRate` × notional × (2 + TP)).
 *   atajo: se supone que el TP sale como taker hasta confirmar en la app que es una orden límite (maker).
 * - Funding: exposición probable, la base más la DCA 1.
 */
export function summarizeDcaPlan(
  plan: DcaPlan,
  context: SummaryContext,
  risk: RiskConfig = defaultRiskConfig,
): RiskSignalSummary {
  const base = at(plan.orders, 0);
  const dca1 = at(plan.orders, 1);
  const takeProfit = plan.binance.takeProfitTarget;
  return {
    strategy: 'dca',
    ...context,
    hasStop: Number.isFinite(plan.stopPrice) && plan.stopPrice > 0,
    maxLossUsdt: plan.maxLossUsdt,
    feesUsdt: base.notional * risk.takerFeeRate * (2 + takeProfit),
    fundingNotionalUsdt: base.notional + dca1.notional,
    expectedProfitUsdt: base.notional * takeProfit,
  };
}
