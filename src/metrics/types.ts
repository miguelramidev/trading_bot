// Tipos de las métricas (TB-16, parte 3): operación cerrada, punto de patrimonio, evento de señal y resumen.
// No dependen del backtest: TB-15 los reutiliza con las operaciones de papel y real que registre `tracking/`.
// Montos en USDT; porcentajes como fracción (0.015 = 1,5%); fechas en milisegundos UTC.

/** Estrategia que generó la operación (el breakout es una operación directa, sin bot de Binance). */
export type MetricsStrategy = 'grid' | 'dca' | 'breakout' | 'trend' | 'grid1h';

/** Una operación cerrada. */
export interface ClosedTrade {
  id: string;
  strategy: MetricsStrategy;
  symbol: string;
  side: 'long' | 'short' | 'neutral';
  openedAt: number;
  closedAt: number;
  /** Capital de la señal. */
  capitalAtOpen: number;
  /** 1R = `maxLossUsdt` del plan. */
  riskUsdt: number;
  grossPnlUsdt: number;
  /** Comisiones pagadas (positivas). */
  feesUsdt: number;
  /** Funding con signo: positivo si se cobró, negativo si se pagó. */
  fundingUsdt: number;
  /** Bruto − comisiones + funding. */
  netPnlUsdt: number;
  exitReason: string;
  /**
   * `true` si la señal fue tomada (el CEO la operó). En el backtest todas van en `true`; en papel y real, solo las
   * que el CEO eligió, para comparar el sistema completo contra sus decisiones.
   */
  taken: boolean;
}

/** Patrimonio en un momento (capital realizado más resultado no realizado). */
export interface EquityPoint {
  t: number;
  equityUsdt: number;
}

/** Resultado de evaluar una señal con setup. */
export type SignalOutcome = 'taken' | 'strategy_rejected' | 'risk_rejected' | 'skipped_gap';

/** Una evaluación de señal. `skipped_gap` no cuenta como señal. */
export interface SignalEvent {
  t: number;
  strategy: MetricsStrategy;
  symbol: string;
  outcome: SignalOutcome;
  /** Código completo del rechazo (`grid:min_notional_per_grid`, `risk:max_open_bots`); ausente si `taken` o `skipped_gap`. */
  code?: string;
}

/** Resumen de un conjunto de operaciones. */
export interface Metrics {
  n: number;
  wins: number;
  /** Fracción de operaciones con neto > 0. */
  winRate: number;
  /** Promedio del neto de las ganadoras (>= 0). */
  avgWinUsdt: number;
  /** Promedio de la pérdida de las no ganadoras, en valor absoluto (>= 0). */
  avgLossUsdt: number;
  expectancyUsdt: number;
  /** Promedio de neto / capitalAtOpen. */
  expectancyPctCapital: number;
  /** Promedio de neto / riskUsdt. */
  expectancyR: number;
  /** Ganancias / pérdidas; `null` si no hubo pérdidas. */
  profitFactor: number | null;
  netPnlUsdt: number;
  maxDrawdownUsdt: number;
  /** Fracción del pico. */
  maxDrawdownPct: number;
  longestLosingStreak: number;
  feesUsdt: number;
  fundingUsdt: number;
  /** `n >= minTradesForSignificance`. */
  significant: boolean;
}

/** Conteo de señales de un conjunto de eventos. */
export interface SignalCounts {
  /** Evaluaciones con setup: tomadas + rechazadas. */
  emitted: number;
  taken: number;
  /** Rechazos por código. */
  rejected: Record<string, number>;
}

/** Conteo total, por estrategia y huecos de velas saltados (que no cuentan como señal). */
export interface SignalSummary extends SignalCounts {
  byStrategy: Record<string, SignalCounts>;
  skippedGap: number;
}
