// Tendencia de 1h con retroceso (TB-40/TB-43): función pura, sin red, base, reloj ni logs. Con velas de 15m cerradas y la lectura de
// la última vela de 1h cerrada arma una entrada a mercado con stop (ATR o swing) y objetivo a 2R; no abre nada ni llama al exchange.
import { defaultRiskConfig, type RiskConfig } from '../../config/risk.js';
import { defaultTrendPullbackConfig, type TrendPullbackConfig } from '../../config/trend-pullback.js';
import { INTERVAL_MS } from '../../exchange/types.js';
import { atr } from '../../indicators/atr.js';
import { at } from '../../indicators/guards.js';
import { rsi } from '../../indicators/rsi.js';
import { calculatePositionSize, type Side } from '../../risk/position-size.js';
import { snap } from '../round.js';
import { lastConfirmedPivot } from './swing.js';
import type { TrendBar, TrendInput, TrendPlan, TrendResult } from './types.js';

const BAR_MS = INTERVAL_MS['15m'];
const HOUR_MS = INTERVAL_MS['1h'];
/** Tolerancia del cruce del RSI por el redondeo de la coma flotante (no es un parámetro de la estrategia). */
export const RSI_LEVEL_EPSILON = 1e-9;

/** Primer problema de la serie: valores no finitos, vela incoherente, desalineada o no seguida, o última vela que no cierra en `decidedAt`. */
function candlesProblem(candles: readonly TrendBar[], decidedAt: number): string | null {
  for (let i = 0; i < candles.length; i++) {
    const bar = at(candles, i);
    if (![bar.openTime, bar.open, bar.high, bar.low, bar.close].every(Number.isFinite)) {
      return `La vela ${i} tiene valores no finitos.`;
    }
    if (![bar.open, bar.high, bar.low, bar.close].every((price) => price > 0)) {
      return `La vela ${i} tiene precios menores o iguales a cero.`;
    }
    const coherent = bar.low <= bar.open && bar.low <= bar.close && bar.high >= bar.open && bar.high >= bar.close;
    if (!coherent) return `La vela ${i} rompe low <= open, close <= high.`;
    if (bar.openTime % BAR_MS !== 0) return `La vela ${i} no está alineada a 15m (UTC).`;
    if (i > 0 && bar.openTime - at(candles, i - 1).openTime !== BAR_MS) {
      return `La vela ${i} no está separada exactamente ${BAR_MS} ms de la anterior (velas de 15m, seguidas y en orden).`;
    }
  }
  const last = at(candles, candles.length - 1);
  if (last.openTime + BAR_MS !== decidedAt) {
    return 'La última vela no es la última cerrada en el momento de la decisión (miraría el futuro o usaría datos viejos).';
  }
  return null;
}

/**
 * Busca un retroceso del RSI a favor de la tendencia de 1h en la última vela de 15m cerrada y, si lo hay, arma el plan.
 *
 * Regla, en orden (`t` es la última vela de la ventana y `c` su cierre):
 * 1. `rewardRiskTarget < risk.minRewardRisk`: `rejected / invalid_config`.
 * 2. Menos de `entryWindowCandles` velas: `no_setup / insufficient_candles`. Si llegan más, se usan solo las últimas. Velas no
 *    válidas o que no cierran en `decidedAt`: `rejected / invalid_candles`.
 * 3. La lectura de 1h tiene que ser la de la última vela de 1h cerrada en T (`closedAt <= decidedAt < closedAt + 1h`); si no,
 *    `rejected / stale_hourly`. Así la función misma impide usar la vela de 1h en curso o una vieja.
 * 4. Régimen distinto de `tendencia`: `no_setup / regime_not_trending`. Dirección `ninguna`: `no_setup / trend_not_aligned`.
 * 5. Cruce del RSI: largo con dirección alcista, `RSI[t−1] < rsiLongLevel` y `RSI[t] >= rsiLongLevel`; corto con dirección bajista,
 *    `RSI[t−1] > rsiShortLevel` y `RSI[t] <= rsiShortLevel`. Si no, `no_setup / no_rsi_cross`.
 * 6. Stop, redondeado al `tickSize` hacia afuera: variante A, `c ∓ stopAtrMultiple × ATR`; variante B, el último pivote
 *    confirmado de la ventana (`no_swing` si no hay; `swing_wrong_side` si queda del lado equivocado de `c`).
 * 7. Objetivo a `rewardRiskTarget` veces la distancia al stop, redondeado hacia afuera: el R:R en ticks queda mayor o igual.
 * 8. Cantidad, apalancamiento (`ceil`, máximo `risk.maxLeverage`) y liquidación con `calculatePositionSize`; sus rechazos salen tal cual.
 *
 * La entrada es a mercado en la apertura siguiente: `c` es solo la referencia del cálculo. Los indicadores usan la ventana fija,
 * así el resultado no cambia con velas de más al principio.
 */
export function planTrendPullback(
  input: TrendInput,
  config: TrendPullbackConfig = defaultTrendPullbackConfig,
  risk: RiskConfig = defaultRiskConfig,
): TrendResult {
  const { hourly, decidedAt, capital, filters } = input;
  if (config.rewardRiskTarget < risk.minRewardRisk) {
    return {
      status: 'rejected',
      code: 'invalid_config',
      reason: `rewardRiskTarget (${config.rewardRiskTarget}) no puede ser menor que el mínimo de riesgo minRewardRisk (${risk.minRewardRisk}).`,
    };
  }
  if (input.candles15m.length < config.entryWindowCandles) return { status: 'no_setup', code: 'insufficient_candles' };
  const candles = input.candles15m.slice(-config.entryWindowCandles);
  const problem = candlesProblem(candles, decidedAt);
  if (problem) return { status: 'rejected', code: 'invalid_candles', reason: problem };

  if (!(hourly.closedAt <= decidedAt && decidedAt < hourly.closedAt + HOUR_MS)) {
    return {
      status: 'rejected',
      code: 'stale_hourly',
      reason: 'La lectura de 1h no es la de la última vela de 1h cerrada en el momento de la decisión (es futura o vieja).',
    };
  }
  if (hourly.regime !== 'tendencia') return { status: 'no_setup', code: 'regime_not_trending' };
  if (hourly.direction === 'ninguna') return { status: 'no_setup', code: 'trend_not_aligned' };

  const t = candles.length - 1;
  const close = at(candles, t).close;
  const rsiSeries = rsi(candles.map((bar) => bar.close), config.rsiPeriod);
  const rsiNow = at(rsiSeries, t);
  const rsiPrev = at(rsiSeries, t - 1);
  const atrNow = at(atr(candles, config.atrPeriod), t);
  if (![rsiNow, rsiPrev, atrNow].every(Number.isFinite) || atrNow <= 0) {
    return { status: 'rejected', code: 'invalid_candles', reason: 'El RSI o el ATR de la última vela no son números válidos.' };
  }

  // El nivel se corre un poco hacia el lado que no cruza: un RSI de 40 exacto en la matemática da 39,99999999999999 en coma flotante.
  const longLevel = config.rsiLongLevel - RSI_LEVEL_EPSILON;
  const shortLevel = config.rsiShortLevel + RSI_LEVEL_EPSILON;
  let side: Side;
  if (hourly.direction === 'alcista' && rsiPrev < longLevel && rsiNow >= longLevel) side = 'long';
  else if (hourly.direction === 'bajista' && rsiPrev > shortLevel && rsiNow <= shortLevel) side = 'short';
  else return { status: 'no_setup', code: 'no_rsi_cross' };

  // Un largo redondea el stop hacia abajo (más lejos) y el objetivo hacia arriba; el corto, al revés.
  const outward = side === 'long' ? 'down' : 'up';
  const forward = side === 'long' ? 'up' : 'down';
  const sign = side === 'long' ? 1 : -1;
  const { tickSize, tickDecimals } = filters;

  let rawStop = close - sign * config.stopAtrMultiple * atrNow;
  let swingIndexAgo: number | null = null;
  if (config.stopMode === 'swing') {
    const pivot = lastConfirmedPivot(candles, side, config.swingSideCandles);
    if (!pivot) return { status: 'rejected', code: 'no_swing', reason: 'No hay un pivote de swing confirmado dentro de la ventana de velas.' };
    rawStop = pivot.price;
    swingIndexAgo = pivot.indexAgo;
  }
  const stop = snap(rawStop, tickSize, tickDecimals, outward);
  if (config.stopMode === 'swing' && sign * (close - stop) <= 0) {
    return { status: 'rejected', code: 'swing_wrong_side', reason: `El stop del swing (${stop}) queda del lado equivocado del cierre (${close}).` };
  }
  const takeProfit = snap(close + sign * config.rewardRiskTarget * Math.abs(close - stop), tickSize, tickDecimals, forward);
  if (!(takeProfit > 0)) {
    return { status: 'rejected', code: 'invalid_take_profit', reason: `El objetivo (${takeProfit}) no es un precio positivo: el stop queda demasiado lejos.` };
  }

  const size = calculatePositionSize({ capital, entry: close, stop, side, filters, config: risk });
  if (!size.ok) return { status: 'rejected', code: size.code, reason: size.reason };

  const stopDistance = Math.abs(close - stop);
  const takeProfitDistance = Math.abs(takeProfit - close);
  // La relación se mide en ticks enteros: restar precios con decimales deja ruido (1,9999999999999982 en vez de 2).
  const stopTicks = Math.round(stopDistance / tickSize);
  const takeProfitTicks = Math.round(takeProfitDistance / tickSize);
  const plan: TrendPlan = {
    symbol: filters.symbol,
    stopMode: config.stopMode,
    side,
    direction: hourly.direction,
    decidedAt,
    entry: { type: 'market', referencePrice: close },
    stopPrice: stop,
    takeProfitPrice: takeProfit,
    quantity: size.quantity,
    notional: size.notional,
    leverage: size.leverage,
    marginUsdt: size.margin,
    riskUsdt: size.riskUsdt,
    liquidationPrice: size.liquidationPrice,
    maxLossUsdt: size.riskUsdt + size.quantity * (close + stop) * risk.slippageRate,
    stopPct: stopDistance / close,
    takeProfitPct: takeProfitDistance / close,
    rewardRisk: takeProfitTicks / stopTicks,
    rsiPrev,
    rsi: rsiNow,
    atr: atrNow,
    swingIndexAgo,
    hourly,
  };
  return { status: 'plan', plan };
}
