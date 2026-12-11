// Contexto de cada operación de la tendencia de 1h (TB-43, parte 6; diseño en docs/design/TB-43-backtest-tendencia-btc.md, sección 7):
// hora y día en Asunción, ADX, distancia a la EMA 200, separación entre las EMA, tendencia diaria a favor o en contra, ATR % y su percentil,
// RSI, funding, distancia del stop y velas hasta la salida. Es solo informativo (no decide nada) y se arma al registrar el cierre con lo
// que se sabía en la decisión. Funciones puras: sin red, base ni reloj.
import type { TrendPullbackConfig } from '../config/trend-pullback.js';
import { INTERVAL_MS, type Candle, type SymbolFilters } from '../exchange/types.js';
import { atr } from '../indicators/atr.js';
import { at } from '../indicators/guards.js';
import { snap } from '../strategies/round.js';
import type { DailyTrendReading } from '../strategies/dca/types.js';
import type { TrendPlan } from '../strategies/trend-pullback/index.js';
import type { DirectClosedPosition } from './types.js';

const BAR_15M = INTERVAL_MS['15m'];
const MS_PER_DAY = INTERVAL_MS['1d'];

/** Relación de la tendencia diaria (Donchian 1d) con el lado de la operación. */
export type DailyTrendRelation = 'a_favor' | 'en_contra' | 'ninguna' | 'sin_datos';

/** Fecha y hora del llenado de la entrada en la zona de la franja (por defecto `America/Asuncion`). */
export interface LocalTime {
  /** `AAAA-MM-DD`. */
  date: string;
  /** `HH:MM`. */
  time: string;
  /** 0 a 23. */
  hour: number;
  /** Día de la semana en español, en minúsculas. */
  weekday: string;
}

/** Contexto informativo de una operación (va en `trades[].context` del JSON). Los porcentajes son fracciones con signo. */
export interface TrendContext {
  asuncion: LocalTime;
  /** `fromHour <= hour < toHour` de la franja del CEO (09:00 incluido, 23:00 excluido). */
  inSchedule: boolean;
  adx1h: number;
  ema50: number;
  ema200: number;
  /** `(c − EMA200) / EMA200`, con `c` el cierre de la vela de 15m de la señal. */
  priceToEma200Pct: number;
  /** `(EMA50 − EMA200) / EMA200`. */
  emaSpreadPct: number;
  dailyTrend: DailyTrendReading;
  dailyTrendRelation: DailyTrendRelation;
  atr15m: number;
  /** ATR ÷ `c`. */
  atr15mPct: number;
  /** 0 a 100: % de las velas de 15m de los últimos N días hasta la señal con ATR % menor o igual al actual; `null` si el tramo no tiene N días. */
  atr15mPercentile: number | null;
  rsi: number;
  rsiPrev: number;
  fundingRateAtDecision: number;
  /** Funding cobrado (positivo) o pagado (negativo) en la operación. */
  fundingUsdt: number;
  stopPct: number;
  takeProfitPct: number;
  rewardRisk: number;
  /** Variante B: cuántas velas atrás estaba el pivote; `null` en la variante A. */
  swingIndexAgo: number | null;
  /** Stop y objetivo que daría la variante A, también en las operaciones de B. */
  atrStopPrice: number;
  atrTakeProfitPrice: number;
  /** `ceil((salida − entrada) / 15m)`. */
  barsToExit15m: number;
  durationMinutes: number;
}

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'] as const;

/** Fecha y hora de `ms` (UTC) en la zona IANA `timeZone`; la base IANA resuelve el horario de verano de cada año. */
export function localTimeOf(ms: number, timeZone: string): LocalTime {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  const [year, month, day] = [Number(get('year')), Number(get('month')), Number(get('day'))];
  const hour = Number(get('hour'));
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
    hour,
    weekday: WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] ?? '',
  };
}

/** Relación de la tendencia diaria con el lado: a favor si el largo va con `alcista` o el corto con `bajista`. */
export function dailyRelation(dailyTrend: DailyTrendReading, side: 'long' | 'short'): DailyTrendRelation {
  if (dailyTrend === 'sin_datos' || dailyTrend === 'ninguna') return dailyTrend;
  return (dailyTrend === 'alcista') === (side === 'long') ? 'a_favor' : 'en_contra';
}

/** ATR % (ATR ÷ cierre) de cada vela de 15m, por tramo contiguo: el calentamiento de cada tramo empieza de nuevo. `NaN` donde no hay ATR. */
export function atrPercentSeries(candles15m: readonly Candle[], starts: readonly number[], atrPeriod: number): number[] {
  const out: number[] = new Array<number>(candles15m.length).fill(NaN);
  let from = 0;
  for (let i = 1; i <= candles15m.length; i += 1) {
    if (i < candles15m.length && starts[i] === starts[from]) continue;
    const segment = candles15m.slice(from, i);
    atr(segment, atrPeriod).forEach((value, j) => {
      out[from + j] = value / at(segment, j).close;
    });
    from = i;
  }
  return out;
}

/**
 * Percentil (0 a 100) del ATR % de la vela `index` entre las velas de 15m de los últimos `days` días hasta ella, incluida. `null` si la
 * ventana cruza un hueco, empieza antes de la serie o tiene valores sin calcular.
 */
export function atrPercentile(atrPct: readonly number[], starts: readonly number[], index: number, days: number): number | null {
  const size = days * (MS_PER_DAY / BAR_15M);
  const from = index - size + 1;
  if (from < (starts[index] ?? 0)) return null;
  const window = atrPct.slice(from, index + 1);
  const current = atrPct[index];
  if (current === undefined || window.some((v) => !Number.isFinite(v))) return null;
  return (100 * window.filter((v) => v <= current).length) / window.length;
}

/** Stop y objetivo de la variante A (a `stopAtrMultiple` ATR, objetivo a `rewardRiskTarget` R) para el plan, redondeados hacia afuera. */
export function atrVariantPrices(plan: TrendPlan, config: TrendPullbackConfig, filters: SymbolFilters): { stopPrice: number; takeProfitPrice: number } {
  const sign = plan.side === 'long' ? 1 : -1;
  const close = plan.entry.referencePrice;
  const { tickSize, tickDecimals } = filters;
  const stopPrice = snap(close - sign * config.stopAtrMultiple * plan.atr, tickSize, tickDecimals, sign === 1 ? 'down' : 'up');
  const takeProfitPrice = snap(close + sign * config.rewardRiskTarget * Math.abs(close - stopPrice), tickSize, tickDecimals, sign === 1 ? 'up' : 'down');
  return { stopPrice, takeProfitPrice };
}

/** Lo que sabía la decisión y no trae el plan. */
export interface TrendContextInput {
  plan: TrendPlan;
  closed: DirectClosedPosition;
  config: TrendPullbackConfig;
  filters: SymbolFilters;
  /** Tendencia diaria en T (`lastClosedDailyIndex`). */
  dailyTrend: DailyTrendReading;
  /** Última tasa de funding liquidada en T. */
  fundingRateAtDecision: number;
  /** Percentil del ATR % ya calculado (`atrPercentile`). */
  atr15mPercentile: number | null;
}

/** Arma el contexto de una operación cerrada. */
export function buildTrendContext(input: TrendContextInput): TrendContext {
  const { plan, closed, config, filters } = input;
  const close = plan.entry.referencePrice;
  const { emaFast, emaSlow, adx } = plan.hourly;
  const local = localTimeOf(closed.openedAt, config.schedule.timeZone);
  const atrVariant = atrVariantPrices(plan, config, filters);
  return {
    asuncion: local,
    inSchedule: local.hour >= config.schedule.fromHour && local.hour < config.schedule.toHour,
    adx1h: adx,
    ema50: emaFast,
    ema200: emaSlow,
    priceToEma200Pct: (close - emaSlow) / emaSlow,
    emaSpreadPct: (emaFast - emaSlow) / emaSlow,
    dailyTrend: input.dailyTrend,
    dailyTrendRelation: dailyRelation(input.dailyTrend, plan.side),
    atr15m: plan.atr,
    atr15mPct: plan.atr / close,
    atr15mPercentile: input.atr15mPercentile,
    rsi: plan.rsi,
    rsiPrev: plan.rsiPrev,
    fundingRateAtDecision: input.fundingRateAtDecision,
    fundingUsdt: closed.fundingUsdt,
    stopPct: plan.stopPct,
    takeProfitPct: plan.takeProfitPct,
    rewardRisk: plan.rewardRisk,
    swingIndexAgo: plan.swingIndexAgo,
    atrStopPrice: atrVariant.stopPrice,
    atrTakeProfitPrice: atrVariant.takeProfitPrice,
    barsToExit15m: Math.ceil((closed.closedAt - closed.openedAt) / BAR_15M),
    durationMinutes: (closed.closedAt - closed.openedAt) / 60_000,
  };
}
