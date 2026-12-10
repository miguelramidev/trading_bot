// Breakout de tendencia (TB-33, docs/strategy.md): función pura, sin red, base, reloj ni logs. Con velas cerradas y la
// tendencia diaria arma una orden límite de entrada con stop a ATR y take profit fijo; no abre nada ni llama al exchange.
import { defaultBreakoutConfig, type BreakoutConfig } from '../../config/breakout.js';
import { defaultRiskConfig, type RiskConfig } from '../../config/risk.js';
import { INTERVAL_MS } from '../../exchange/types.js';
import { atr } from '../../indicators/atr.js';
import { at } from '../../indicators/guards.js';
import { calculatePositionSize, type Side } from '../../risk/position-size.js';
import { snap } from '../round.js';
import type { BreakoutBar, BreakoutInput, BreakoutPlan, BreakoutResult, BreakoutTimeframe } from './types.js';

/** Primer problema de la serie: valores no finitos, vela incoherente, separación distinta de la temporalidad o última vela que no cierra en `decidedAt`. */
function candlesProblem(candles: readonly BreakoutBar[], timeframe: BreakoutTimeframe, decidedAt: number): string | null {
  const intervalMs = INTERVAL_MS[timeframe];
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
    if (bar.openTime % intervalMs !== 0) return `La vela ${i} no está alineada a la temporalidad ${timeframe} (UTC).`;
    if (i > 0 && bar.openTime - at(candles, i - 1).openTime !== intervalMs) {
      return `La vela ${i} no está separada exactamente ${intervalMs} ms de la anterior (velas de ${timeframe}, seguidas y en orden).`;
    }
  }
  const last = at(candles, candles.length - 1);
  if (last.openTime + intervalMs !== decidedAt) {
    return 'La última vela no es la última cerrada en el momento de la decisión (miraría el futuro o usaría datos viejos).';
  }
  return null;
}

/**
 * Busca un breakout de tendencia en la última vela cerrada y, si lo hay, arma el plan de la operación directa.
 *
 * Regla, en orden (el canal son las `channelCandles` velas anteriores a la última, sin incluirla):
 * 1. Menos de `max(channelCandles, atrWarmupCandles) + 1` velas: `no_setup / insufficient_candles`. Si llegan más, se usan solo las últimas de esa ventana. Velas no válidas: `rejected / invalid_candles`.
 * 2. Tendencia diaria `ninguna`: `no_setup / no_daily_trend`.
 * 3. Largo si la tendencia es `alcista` y el cierre supera el máximo del canal; corto si es `bajista` y el cierre queda debajo del
 *    mínimo. Un cierre igual no rompe. Contra la tendencia o sin ruptura: `no_setup / no_breakout`.
 * 4. Entrada límite al cierre (hacia abajo en un largo, hacia arriba en un corto); stop a `stopAtrMultiple` ATR de la entrada y take
 *    profit a `rewardRiskTarget` veces la distancia al stop, los dos redondeados al `tickSize` hacia afuera: la relación ganancia/riesgo
 *    en precios queda mayor o igual que el objetivo.
 * 5. Cantidad, apalancamiento y liquidación con `calculatePositionSize` (con el precio de la límite); sus rechazos salen tal cual.
 * 6. La orden vale `entryValidityCandles` velas desde el cierre de la señal.
 *
 * El ATR se calcula sobre la ventana fija (suavizado de Wilder): el resultado no cambia con velas de más al principio.
 *
 * No mira `enabled`: el freno del breakout archivado vive en `advise`, así que el bot en vivo tiene que pasar siempre por `advise`.
 */
export function planBreakout(
  input: BreakoutInput,
  config: BreakoutConfig = defaultBreakoutConfig,
  risk: RiskConfig = defaultRiskConfig,
): BreakoutResult {
  const { timeframe, dailyTrend, decidedAt, capital, filters } = input;
  if (config.rewardRiskTarget < risk.minRewardRisk) {
    return {
      status: 'rejected',
      code: 'invalid_config',
      reason: `rewardRiskTarget (${config.rewardRiskTarget}) no puede ser menor que el mínimo de riesgo minRewardRisk (${risk.minRewardRisk}).`,
    };
  }
  const windowSize = Math.max(config.channelCandles, config.atrWarmupCandles) + 1;
  if (input.candles.length < windowSize) return { status: 'no_setup', code: 'insufficient_candles' };
  const candles = input.candles.slice(-windowSize);
  const problem = candlesProblem(candles, timeframe, decidedAt);
  if (problem) return { status: 'rejected', code: 'invalid_candles', reason: problem };
  if (dailyTrend === 'ninguna') return { status: 'no_setup', code: 'no_daily_trend' };

  const last = at(candles, candles.length - 1);
  const channel = candles.slice(-(config.channelCandles + 1), -1);
  const channelHigh = Math.max(...channel.map((bar) => bar.high));
  const channelLow = Math.min(...channel.map((bar) => bar.low));
  let side: Side;
  if (dailyTrend === 'alcista' && last.close > channelHigh) side = 'long';
  else if (dailyTrend === 'bajista' && last.close < channelLow) side = 'short';
  else return { status: 'no_setup', code: 'no_breakout' };

  const lastAtr = atr(candles, config.atrPeriod).at(-1);
  if (lastAtr === undefined || !Number.isFinite(lastAtr) || lastAtr <= 0) {
    return { status: 'rejected', code: 'invalid_candles', reason: 'El ATR de la última vela no es un número positivo.' };
  }

  // Un largo redondea la entrada hacia abajo y el stop también (más lejos); el TP hacia arriba. El corto, al revés.
  const outward = side === 'long' ? 'down' : 'up';
  const forward = side === 'long' ? 'up' : 'down';
  const sign = side === 'long' ? 1 : -1;
  const { tickSize, tickDecimals } = filters;
  const entry = snap(last.close, tickSize, tickDecimals, outward);
  const stop = snap(entry - sign * config.stopAtrMultiple * lastAtr, tickSize, tickDecimals, outward);
  const takeProfit = snap(entry + sign * config.rewardRiskTarget * Math.abs(entry - stop), tickSize, tickDecimals, forward);
  if (!(takeProfit > 0)) {
    return { status: 'rejected', code: 'invalid_take_profit', reason: `El take profit (${takeProfit}) no es un precio positivo: el stop queda demasiado lejos.` };
  }

  const size = calculatePositionSize({ capital, entry, stop, side, filters, config: risk });
  if (!size.ok) return { status: 'rejected', code: size.code, reason: size.reason };

  const stopDistance = Math.abs(entry - stop);
  const takeProfitDistance = Math.abs(takeProfit - entry);
  // La relación se mide en ticks enteros: restar precios con decimales deja ruido (1,9999999999999982 en vez de 2).
  const stopTicks = Math.round(stopDistance / tickSize);
  const takeProfitTicks = Math.round(takeProfitDistance / tickSize);
  const plan: BreakoutPlan = {
    symbol: filters.symbol,
    timeframe,
    side,
    dailyTrend,
    decidedAt,
    entry: { type: 'limit', price: entry, validUntil: decidedAt + config.entryValidityCandles * INTERVAL_MS[timeframe] },
    stopPrice: stop,
    takeProfitPrice: takeProfit,
    quantity: size.quantity,
    notional: size.notional,
    leverage: size.leverage,
    marginUsdt: size.margin,
    riskUsdt: size.riskUsdt,
    liquidationPrice: size.liquidationPrice,
    maxLossUsdt: size.riskUsdt + size.quantity * stop * risk.slippageRate,
    stopPct: stopDistance / entry,
    takeProfitPct: takeProfitDistance / entry,
    rewardRisk: takeProfitTicks / stopTicks,
    atr: lastAtr,
    channelHigh,
    channelLow,
  };
  return { status: 'plan', plan };
}
