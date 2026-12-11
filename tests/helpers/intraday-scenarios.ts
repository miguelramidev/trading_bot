// Escenarios sintéticos para probar el motor intradía del backtest (TB-43, parte 6): una sola serie de velas de 5m armada por tramos
// lineales, de la que salen las velas de 15m, 1h y 1d agregadas (así son coherentes entre sí), más el funding y los filtros. Con un
// régimen de 1h y una ventana de 15m chicos (EMA 5/20, 80 y 140 velas) para no necesitar meses de datos. Sin red ni azar.
import { parseGridHourlyConfig, type GridHourlyConfig } from '../../src/config/grid-hourly.js';
import { parseHourlyRegimeConfig, type HourlyRegimeConfig } from '../../src/config/hourly-regime.js';
import { parseRiskConfig } from '../../src/config/risk.js';
import { parseTrendPullbackConfig, trendRiskOverrides, type TrendPullbackConfig } from '../../src/config/trend-pullback.js';
import { INTERVAL_MS, type Candle, type FundingRateRow, type Interval } from '../../src/exchange/types.js';
import { assembleIntradayData, type IntradayData, type RawIntradayData } from '../../src/backtest/intraday-data.js';
import type { GridHourlyRunSpec } from '../../src/backtest/intraday-grid-hourly.js';
import type { TrendRunSpec } from '../../src/backtest/intraday-engine.js';
import { HOUR_MS, T0, testFilters } from './backtest-scenarios.js';

export { HOUR_MS, T0 };
export const M5_MS = INTERVAL_MS['5m'];
export const M15_MS = INTERVAL_MS['15m'];
export const SYMBOL = 'BTCUSDT';

/** Régimen de 1h chico: EMA 5/20 y ventana de 80 velas (el ADX con su período de siempre). */
export const fastHourly = parseHourlyRegimeConfig({ emaFastPeriod: 5, emaSlowPeriod: 20, windowCandles: 80 });

/** Tendencia con ventana de 140 velas de 15m y percentil del ATR de 1 día (96 velas). `stopMode` elige la variante. */
export function fastTrend(stopMode: 'atr' | 'swing' = 'atr', overrides: Record<string, unknown> = {}): TrendPullbackConfig {
  return parseTrendPullbackConfig({ entryWindowCandles: 140, atrPercentileDays: 1, stopMode, ...overrides });
}

/** Un tramo de la serie de 5m: `candles` velas que llevan el cierre en línea recta hasta `to`. */
export interface Leg {
  candles: number;
  to: number;
}

/** Velas de 5m desde `T0`, una por paso de cada tramo; cada vela abre donde cerró la anterior y tiene mechas de `wick` más 0,00 a 0,06 arriba y abajo. Precios al tick (0,01), como los de Binance. */
export function candles5mFromLegs(legs: readonly Leg[], startPrice = 100, wick = 0.15, start = T0): Candle[] {
  const candles: Candle[] = [];
  // La mecha varía 0,01 por vela (sin empates entre velas vecinas, así los pivotes de swing son estrictos).
  const wickOf = (index: number): number => wick + 0.01 * (index % 7);
  let price = startPrice;
  for (const leg of legs) {
    const from = price;
    for (let k = 1; k <= leg.candles; k += 1) {
      const close = Math.round((from + ((leg.to - from) * k) / leg.candles) * 100) / 100; // al tick de los filtros (0,01)
      const openTime = start + candles.length * M5_MS;
      candles.push({
        symbol: SYMBOL,
        interval: '5m',
        openTime,
        closeTime: openTime + M5_MS - 1,
        open: price,
        high: Math.max(price, close) + wickOf(candles.length),
        low: Math.min(price, close) - wickOf(candles.length),
        close,
        volume: 1,
        quoteVolume: close,
        trades: 1,
      });
      price = close;
    }
  }
  return candles;
}

/** Agrega velas de 5m en velas de `interval`, alineadas a su tamaño; descarta los grupos incompletos. */
export function aggregate(candles5m: readonly Candle[], interval: Exclude<Interval, '5m'>): Candle[] {
  const ms = INTERVAL_MS[interval];
  const groups = new Map<number, Candle[]>();
  for (const candle of candles5m) {
    const bucket = Math.floor(candle.openTime / ms) * ms;
    groups.set(bucket, [...(groups.get(bucket) ?? []), candle]);
  }
  const out: Candle[] = [];
  for (const [openTime, group] of groups) {
    const first = group[0];
    const last = group[group.length - 1];
    if (first === undefined || last === undefined || group.length !== ms / M5_MS) continue;
    out.push({
      symbol: first.symbol,
      interval,
      openTime,
      closeTime: openTime + ms - 1,
      open: first.open,
      high: Math.max(...group.map((c) => c.high)),
      low: Math.min(...group.map((c) => c.low)),
      close: last.close,
      volume: group.length,
      quoteVolume: last.close * group.length,
      trades: group.length,
    });
  }
  return out;
}

/** Una fila de funding en `time` (tasa 0,0001, con precio de marca). */
export function fundingAt(time: number, rate = 0.0001, markPrice: number | null = 100): FundingRateRow {
  return { symbol: SYMBOL, fundingTime: time, fundingRate: rate, markPrice };
}

/** Funding cada 8 h (00:00, 08:00, 16:00 UTC) en todo el rango de las velas. */
export function funding8h(candles5m: readonly Candle[]): FundingRateRow[] {
  const first = candles5m[0]?.openTime ?? T0;
  const last = candles5m[candles5m.length - 1]?.openTime ?? T0;
  const rows: FundingRateRow[] = [];
  for (let time = Math.floor(first / (8 * HOUR_MS)) * 8 * HOUR_MS - 8 * HOUR_MS; time <= last; time += 8 * HOUR_MS) rows.push(fundingAt(time));
  return rows;
}

/** Datos crudos de un escenario: todas las series salen de la de 5m. */
export function rawScenario(candles5m: readonly Candle[], funding: readonly FundingRateRow[] = funding8h(candles5m)): RawIntradayData {
  const last = candles5m[candles5m.length - 1];
  return {
    filters: testFilters(SYMBOL),
    filtersFetchedAt: T0,
    candles5m,
    candles15m: aggregate(candles5m, '15m'),
    candles1h: aggregate(candles5m, '1h'),
    candles1d: aggregate(candles5m, '1d'),
    funding,
    candleGaps: { '5m': [], '15m': [], '1h': [], '1d': [] },
    fundingGaps: [],
    to: last === undefined ? T0 : last.openTime + M5_MS,
  };
}

/** Datos listos para el motor. */
export function scenarioData(candles5m: readonly Candle[], funding?: readonly FundingRateRow[]): IntradayData {
  return assembleIntradayData(SYMBOL, rawScenario(candles5m, funding));
}

/** Los mismos datos como los vería una corrida que termina en `at`: sin velas que cierren después de `at` ni funding posterior. */
export function cutData(data: IntradayData, at: number): IntradayData {
  const closedBy = (interval: Exclude<Interval, '5m'> | '5m') => (c: Candle) => c.openTime + INTERVAL_MS[interval] <= at;
  return assembleIntradayData(data.symbol, {
    filters: data.filters,
    filtersFetchedAt: data.filtersFetchedAt,
    candles5m: data.candles5m.filter(closedBy('5m')),
    candles15m: data.candles15m.filter(closedBy('15m')),
    candles1h: data.candles1h.filter(closedBy('1h')),
    candles1d: data.candles1d.filter(closedBy('1d')),
    funding: data.funding.filter((row) => row.fundingTime <= at),
    candleGaps: data.candleGaps,
    fundingGaps: data.fundingGaps,
    to: Math.min(data.to, at),
  });
}

/**
 * Corrida de prueba: desde `from` (por defecto 100 h después de `T0`, con la historia que piden las ventanas chicas) hasta el final de
 * los datos. `risk` pisa valores del riesgo propio de la tendencia (por ejemplo `maxConsecutiveLossesPerDay`).
 */
export function trendSpec(
  data: IntradayData,
  options: { trend?: TrendPullbackConfig; risk?: Record<string, unknown>; from?: number } = {},
): TrendRunSpec {
  const { trend = fastTrend(), risk: riskOverrides = {}, from = T0 + 100 * HOUR_MS } = options;
  const risk = parseRiskConfig({ ...trendRiskOverrides, ...riskOverrides });
  return {
    period: { from, to: data.to },
    configs: { trend, hourly: fastHourly, risk, makerFeeRate: 0.0002 },
    costs: { makerFeeRate: 0.0002, takerFeeRate: risk.takerFeeRate, slippageRate: risk.slippageRate },
    initialCapital: trend.initialCapital,
  };
}

/** Historia alcista de 100 h (1.200 velas de 5m) de 100 a 130: ADX alto, EMA 5 sobre EMA 20 y precio sobre la EMA 20. */
const HISTORY: readonly Leg[] = [{ candles: 1200, to: 130 }];

/**
 * Tres operaciones largas a favor de la tendencia (el 5 y el 6 de enero de 2024): una ganadora (entra 08:00, objetivo 10:10), una perdedora
 * (entra 18:15, stop 21:25) y una ganadora que cruza las 00:00 UTC (entra 23:00 del 5). El RSI de 15m cae bajo 40 en cada retroceso y la
 * entrada sale al volver a cruzarlo.
 */
export const mixedLegs: readonly Leg[] = [
  ...HISTORY,
  { candles: 36, to: 127.5 },
  { candles: 96, to: 134 },
  { candles: 36, to: 131.5 },
  { candles: 18, to: 133 },
  { candles: 30, to: 130.2 },
  { candles: 100, to: 136 },
  { candles: 60, to: 136 },
];

/**
 * Una operación (entra 07:30 del 5 de enero) con un segundo cruce del RSI mientras sigue abierta: `risk:max_open_bots`. El precio se
 * mueve entre el stop y el objetivo y la operación cierra por objetivo a las 15:10.
 */
export const occupiedLegs: readonly Leg[] = [
  ...HISTORY,
  { candles: 36, to: 127.5 },
  { candles: 18, to: 129.6 },
  { candles: 36, to: 128 },
  { candles: 36, to: 129.5 },
  { candles: 24, to: 131 },
  { candles: 60, to: 131 },
];

// ---------------------------------------------------------------------------------------------------------------------------------
// Escenarios de rango para el grid de 1h (TB-44, parte 8). Velas de 5m SIN mecha (high y low son los extremos de la propia vela), para que
// el piso y el techo del rango sean exactamente los precios que se escriben acá. No se tocan los helpers de arriba (los usa la línea base de
// la tendencia).
// ---------------------------------------------------------------------------------------------------------------------------------

/** Una vela de 5m escrita a mano: `openTime` en ms UTC y los cuatro precios. */
export function bar5m(openTime: number, open: number, high: number, low: number, close: number): Candle {
  return {
    symbol: SYMBOL,
    interval: '5m',
    openTime,
    closeTime: openTime + M5_MS - 1,
    open,
    high,
    low,
    close,
    volume: 1,
    quoteVolume: close,
    trades: 1,
  };
}

/** Velas de 5m seguidas desde `start` con `[open, high, low, close]` a mano, una cada 5 minutos. */
export function handCandles5m(start: number, bars: ReadonlyArray<readonly [number, number, number, number]>): Candle[] {
  return bars.map(([open, high, low, close], i) => bar5m(start + i * M5_MS, open, high, low, close));
}

/** Velas de 5m sin mecha por tramos lineales desde `startPrice` (cada vela abre donde cerró la anterior y cierra al tick de 0,01). */
export function exactCandles5mFromLegs(legs: readonly Leg[], startPrice: number, start: number): Candle[] {
  const candles: Candle[] = [];
  let price = startPrice;
  for (const leg of legs) {
    const from = price;
    for (let k = 1; k <= leg.candles; k += 1) {
      const close = Math.round((from + ((leg.to - from) * k) / leg.candles) * 100) / 100;
      candles.push(bar5m(start + candles.length * M5_MS, price, Math.max(price, close), Math.min(price, close), close));
      price = close;
    }
  }
  return candles;
}

/**
 * Oscilación triangular entre `lo` y `hi` de `hours` horas desde `start` (por defecto `T0`): sube y baja en tramos de `legCandles`
 * velas de 5m (24 = 2 h), empezando en `lo`. Con tramos de 24 velas (4 h por ciclo) los cierres de 1h caen en `lo` (hora 0), a la mitad
 * (horas 1 y 3) y en `hi` (hora 2): la mitad de los cierres quedan estrictamente adentro del rango. El ADX de 1h es bajo (régimen
 * `grid`, alrededor de 7) y el rango de cualquier ventana de 24 o 48 velas es exactamente `[lo, hi]`. Con tramos de 18 velas el ADX
 * sube a más de 30 (no sirve para un rango).
 */
export function triangleCandles5m(hours: number, lo: number, hi: number, legCandles = 24, start = T0): Candle[] {
  const candles: Candle[] = [];
  let price = lo;
  for (let k = 1; k <= hours * 12; k += 1) {
    const phase = k % (2 * legCandles);
    const raw = phase <= legCandles ? lo + ((hi - lo) * phase) / legCandles : hi - ((hi - lo) * (phase - legCandles)) / legCandles;
    const close = Math.round(raw * 100) / 100;
    candles.push(bar5m(start + (k - 1) * M5_MS, price, Math.max(price, close), Math.min(price, close), close));
    price = close;
  }
  return candles;
}

/** Hora de la decisión de los escenarios del grid: el cierre de 1h número 99 desde `T0` (con 80 velas de 1h de ventana, de sobra). */
export const GRID_T = T0 + 99 * HOUR_MS;

/**
 * La historia de los escenarios del grid: 99 horas de oscilación entre `lo` y `hi` que terminan en `GRID_T`, a la mitad del rango
 * (el cierre de la decisión es `(lo + hi) / 2`, bajando). Con `lo = 100` y `hi = 102` el rango mide 2%, caben 4 grillas de 0,5 y los
 * niveles son 100, 100,5, 101, 101,5 y 102.
 */
export function gridHead(lo = 100, hi = 102): Candle[] {
  return triangleCandles5m(99, lo, hi);
}

/** La serie de `head` seguida de `tail` (la cola tiene que empezar donde termina la cabeza). */
export function continued(head: readonly Candle[], tail: readonly Candle[]): Candle[] {
  const last = head[head.length - 1];
  const first = tail[0];
  if (last !== undefined && first !== undefined && first.openTime !== last.openTime + M5_MS) {
    throw new Error('la cola del escenario no empieza justo después de la cabeza');
  }
  return [...head, ...tail];
}

/** Los filtros del escenario con una cantidad mínima grande: con 100 USDT, 4 a 6 órdenes de ~0,6 BTC-ficticios dan 3x a 5x y que 1 USDT de precio mueva el PnL. */
export const gridFilters = { ...testFilters(SYMBOL), minNotional: 60 };

/** Datos de un escenario del grid: las series salen de la de 5m, con `gridFilters` (o los que se pasen). */
export function gridScenarioData(
  candles5m: readonly Candle[],
  options: { funding?: readonly FundingRateRow[]; filters?: typeof gridFilters; raw?: Partial<RawIntradayData> } = {},
): IntradayData {
  const raw = rawScenario(candles5m, options.funding);
  return assembleIntradayData(SYMBOL, { ...raw, filters: options.filters ?? gridFilters, ...options.raw });
}

/**
 * Corrida de prueba del grid de 1h. Por defecto, `from` = `GRID_T` menos 5 minutos (la primera decisión es la de `GRID_T`) y
 * `to` = el final de los datos. `grid` y `risk` pisan valores de la configuración (`rangeCandles: 48`, `maxConsecutiveLossesPerDay`, etc.).
 */
export function gridSpec(
  data: IntradayData,
  options: {
    grid?: Record<string, unknown>;
    risk?: Record<string, unknown>;
    hourly?: HourlyRegimeConfig;
    from?: number;
    to?: number;
    costs?: Partial<GridHourlyRunSpec['costs']>;
  } = {},
): GridHourlyRunSpec {
  const { grid = {}, risk: riskOverrides, hourly = fastHourly, from = GRID_T - M5_MS, to = data.to, costs = {} } = options;
  const gridHourly: GridHourlyConfig = parseGridHourlyConfig({ ...grid, ...(riskOverrides === undefined ? {} : { risk: riskOverrides }) });
  const { risk } = gridHourly;
  return {
    period: { from, to },
    configs: { gridHourly, hourly, risk },
    costs: { makerFeeRate: gridHourly.makerFeeRate, takerFeeRate: risk.takerFeeRate, slippageRate: risk.slippageRate, ...costs },
    initialCapital: gridHourly.initialCapital,
  };
}

/** Régimen de 1h sin filtro de ADX (siempre `grid`): para los escenarios donde el ADX de una serie armada a mano no es lo que se prueba. */
export const anyAdxHourly = parseHourlyRegimeConfig({ emaFastPeriod: 5, emaSlowPeriod: 20, windowCandles: 80, adxTrendMin: 100, adxRangeMax: 100 });
