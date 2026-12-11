// Métricas de un conjunto de operaciones cerradas (TB-16). Funciones puras: sin red, base, reloj ni logs.
// Lista vacía: todo en 0 (nunca NaN), `profitFactor` en null y `significant` en false.
import type { ClosedTrade, EquityPoint, Metrics } from './types.js';

/** Opciones del cálculo. */
export interface MetricsOptions {
  /** Capital con el que arranca la cuenta (base del capital realizado y primer pico). */
  startCapital: number;
  /** Mínimo de operaciones para `significant` (sale de `config.backtest.minTradesForSignificance`). */
  minTradesForSignificance: number;
  /**
   * Curva de patrimonio (el backtest pasa el valuado al cierre de cada vela de 1h). Si falta, el drawdown se mide
   * sobre el capital realizado. En la escalera, el que llama le resta los depósitos antes de pasarla.
   */
  equity?: readonly EquityPoint[];
}

/** Con qué operaciones se calcula: `all` = todas las señales; `taken` = solo las que el CEO tomó. */
export type TradeSelection = 'all' | 'taken';

/** Agrupación de `groupMetrics`. */
export type GroupBy = 'strategy' | 'symbol' | 'strategy_symbol';

const sum = (values: readonly number[]): number => values.reduce((acc, v) => acc + v, 0);

const mean = (values: readonly number[]): number => (values.length === 0 ? 0 : sum(values) / values.length);

/** Operaciones a medir: todas, o solo las tomadas. Con la misma `computeMetrics` se comparan ambos resúmenes. */
export function selectTrades(trades: readonly ClosedTrade[], selection: TradeSelection): ClosedTrade[] {
  return selection === 'taken' ? trades.filter((t) => t.taken) : [...trades];
}

/** Copia ordenada por cierre (estable). */
function byClosedAt(trades: readonly ClosedTrade[]): ClosedTrade[] {
  return [...trades].sort((a, b) => a.closedAt - b.closedAt);
}

/** Promedio de `numerator / denominator` ignorando las operaciones con denominador <= 0. */
function meanRatio(trades: readonly ClosedTrade[], pick: (t: ClosedTrade) => { num: number; den: number }): number {
  const ratios: number[] = [];
  for (const t of trades) {
    const { num, den } = pick(t);
    if (den > 0) ratios.push(num / den);
  }
  return mean(ratios);
}

/** Racha más larga de operaciones seguidas (por cierre) con neto <= 0. */
export function longestLosingStreak(trades: readonly ClosedTrade[]): number {
  let longest = 0;
  let current = 0;
  for (const t of byClosedAt(trades)) {
    current = t.netPnlUsdt > 0 ? 0 : current + 1;
    longest = Math.max(longest, current);
  }
  return longest;
}

/**
 * Profit factor medido en R: suma de los R ganadores / suma de los R perdedores (en valor absoluto), `null` sin pérdidas. Ignora las
 * operaciones sin riesgo positivo, igual que `resultsInR`.
 */
export function profitFactorR(trades: readonly ClosedTrade[]): number | null {
  const results = trades.filter((t) => t.riskUsdt > 0).map((t) => t.netPnlUsdt / t.riskUsdt);
  const grossLoss = Math.abs(sum(results.filter((r) => r < 0)));
  return grossLoss > 0 ? sum(results.filter((r) => r > 0)) / grossLoss : null;
}

/** Patrimonio a lo largo del tiempo medido solo con operaciones cerradas: `startCapital` más el neto acumulado. */
function realizedCurve(trades: readonly ClosedTrade[], startCapital: number): number[] {
  const curve: number[] = [];
  let capital = startCapital;
  for (const t of byClosedAt(trades)) {
    capital += t.netPnlUsdt;
    curve.push(capital);
  }
  return curve;
}

/**
 * Máxima caída desde un pico, en USDT y como fracción del pico. El primer pico es `startCapital`. Los dos máximos se
 * buscan por separado (pueden darse en momentos distintos). Un pico <= 0 no aporta fracción.
 */
export function maxDrawdown(
  values: readonly number[],
  startCapital: number,
): { usdt: number; pct: number } {
  let peak = startCapital;
  let usdt = 0;
  let pct = 0;
  for (const v of values) {
    peak = Math.max(peak, v);
    usdt = Math.max(usdt, peak - v);
    if (peak > 0) pct = Math.max(pct, (peak - v) / peak);
  }
  return { usdt, pct };
}

/**
 * Resumen de las operaciones dadas. Gana si neto > 0. Profit factor = suma de ganancias / suma de pérdidas (neto < 0),
 * `null` sin pérdidas. Las expectativas en % y en R promedian neto/capitalAtOpen y neto/riskUsdt (se ignoran las
 * operaciones con denominador <= 0). El drawdown usa `opts.equity` si viene y, si no, el capital realizado.
 */
export function computeMetrics(trades: readonly ClosedTrade[], opts: MetricsOptions): Metrics {
  const nets = trades.map((t) => t.netPnlUsdt);
  const winNets = nets.filter((x) => x > 0);
  const lossNets = nets.filter((x) => x <= 0);
  const grossLoss = Math.abs(sum(nets.filter((x) => x < 0)));
  const curve = opts.equity ? opts.equity.map((p) => p.equityUsdt) : realizedCurve(trades, opts.startCapital);
  const drawdown = maxDrawdown(curve, opts.startCapital);

  return {
    n: trades.length,
    wins: winNets.length,
    winRate: trades.length === 0 ? 0 : winNets.length / trades.length,
    avgWinUsdt: mean(winNets),
    avgLossUsdt: Math.abs(mean(lossNets)),
    expectancyUsdt: mean(nets),
    expectancyPctCapital: meanRatio(trades, (t) => ({ num: t.netPnlUsdt, den: t.capitalAtOpen })),
    expectancyR: meanRatio(trades, (t) => ({ num: t.netPnlUsdt, den: t.riskUsdt })),
    profitFactor: grossLoss > 0 ? sum(winNets) / grossLoss : null,
    netPnlUsdt: sum(nets),
    maxDrawdownUsdt: drawdown.usdt,
    maxDrawdownPct: drawdown.pct,
    longestLosingStreak: longestLosingStreak(trades),
    feesUsdt: sum(trades.map((t) => t.feesUsdt)),
    fundingUsdt: sum(trades.map((t) => t.fundingUsdt)),
    significant: trades.length >= opts.minTradesForSignificance,
  };
}

function groupKey(trade: ClosedTrade, by: GroupBy): string {
  if (by === 'strategy') return trade.strategy;
  if (by === 'symbol') return trade.symbol;
  return `${trade.strategy}:${trade.symbol}`;
}

/**
 * Métricas por grupo (clave: `grid`, `SOLUSDT` o `grid:SOLUSDT`). Siempre con el capital realizado, porque la cuenta
 * es compartida y no hay curva de patrimonio por grupo: por eso no acepta `equity`.
 */
export function groupMetrics(
  trades: readonly ClosedTrade[],
  by: GroupBy,
  opts: Omit<MetricsOptions, 'equity'>,
): Record<string, Metrics> {
  const groups = new Map<string, ClosedTrade[]>();
  for (const t of trades) {
    const key = groupKey(t, by);
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const result: Record<string, Metrics> = {};
  for (const [key, group] of groups) result[key] = computeMetrics(group, opts);
  return result;
}
