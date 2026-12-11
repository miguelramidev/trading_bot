// Contexto de cada grid de 1h (TB-44, parte 8; docs/design/TB-44-backtest-grid-1h-btc.md, sección 7): hora y día en Asunción de la
// apertura, ADX de 1h, rango y ancho, niveles y apalancamiento, tendencia diaria (Donchian 1d), ATR de 1h en %, funding y duración.
// Es solo informativo (no decide nada) y se arma al registrar el cierre con lo que se sabía en la decisión. Funciones puras.
import type { GridHourlyConfig } from '../config/grid-hourly.js';
import type { HlcBar } from '../indicators/atr.js';
import { atr } from '../indicators/atr.js';
import type { HourlyGridPlan } from '../strategies/grid-hourly/types.js';
import type { DailyTrendReading } from '../strategies/dca/types.js';
import type { HourlyGridClosed } from './grid-hourly-sim.js';
import { localTimeOf, type LocalTime } from './trend-context.js';

const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;

/** Contexto informativo de un grid de 1h (va en `grids[].context` del JSON). Los porcentajes son fracciones. */
export interface GridHourlyContext {
  /** Fecha y hora de la apertura (`openedAt`) en la zona de la franja. */
  asuncion: LocalTime;
  /** `fromHour <= hour < toHour` de la franja del CEO (09:00 incluido, 23:00 excluido). */
  inSchedule: boolean;
  adx1h: number;
  /** 24 o 48. */
  rangeWindowHours: 24 | 48;
  lowerPrice: number;
  upperPrice: number;
  /** `(techo − piso) ÷ piso`. */
  rangeWidthPct: number;
  /** Cantidad de grillas (intervalos). */
  grids: number;
  /** `grids + 1` precios, del piso al techo. */
  levels: readonly number[];
  quantityPerGrid: number;
  notional: number;
  leverage: number;
  /** Lectura Donchian 1d en la decisión. El grid es neutral: no hay "a favor" ni "en contra". */
  dailyTrend: DailyTrendReading;
  /** ATR de 1h de la ventana de la decisión y ATR ÷ cierre de la decisión (`NaN` si la ventana no alcanza). */
  atr1h: number;
  atr1hPct: number;
  /** Última tasa liquidada en la decisión. */
  fundingRateAtDecision: number;
  /** Funding cobrado (positivo) o pagado (negativo) en el grid. */
  fundingUsdt: number;
  fills: number;
  cycles: number;
  durationMinutes: number;
  durationHours: number;
}

/** Lo que sabía la decisión y no trae el plan. */
export interface GridHourlyContextInput {
  plan: HourlyGridPlan;
  closed: HourlyGridClosed;
  schedule: GridHourlyConfig['schedule'];
  dailyTrend: DailyTrendReading;
  fundingRateAtDecision: number;
  /** ATR de 1h ya calculado (`lastAtr`). */
  atr1h: number;
}

/** Último ATR (Wilder) de `period` sobre `bars`; `NaN` si hay menos velas que el período. */
export function lastAtr(bars: readonly HlcBar[], period: number): number {
  return atr(bars, period).at(-1) ?? NaN;
}

/** Arma el contexto de un grid cerrado. */
export function buildGridHourlyContext(input: GridHourlyContextInput): GridHourlyContext {
  const { plan, closed, schedule } = input;
  const local = localTimeOf(closed.openedAt, schedule.timeZone);
  const durationMinutes = (closed.closedAt - closed.openedAt) / MS_PER_MINUTE;
  return {
    asuncion: local,
    inSchedule: local.hour >= schedule.fromHour && local.hour < schedule.toHour,
    adx1h: plan.hourly.adx,
    rangeWindowHours: plan.rangeWindowHours,
    lowerPrice: plan.lowerPrice,
    upperPrice: plan.upperPrice,
    rangeWidthPct: plan.rangeWidthPct,
    grids: plan.grids,
    levels: plan.levels,
    quantityPerGrid: plan.quantityPerGrid,
    notional: plan.notional,
    leverage: plan.leverage,
    dailyTrend: input.dailyTrend,
    atr1h: input.atr1h,
    atr1hPct: input.atr1h / plan.decisionClose,
    fundingRateAtDecision: input.fundingRateAtDecision,
    fundingUsdt: closed.fundingUsdt,
    fills: closed.filledOrders,
    cycles: closed.cycles,
    durationMinutes,
    durationHours: durationMinutes / MINUTES_PER_HOUR,
  };
}
