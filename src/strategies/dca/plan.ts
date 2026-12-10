// Arma el plan de un Futures DCA a favor de la tendencia, o lo rechaza con motivo (docs/strategy.md, sección 3).
// Función pura: velas, régimen y configuración entran; el plan sale. Sin red, base, reloj ni logs.
import type { Regime } from '../../regime/detector.js';
import { adx } from '../../indicators/index.js';
import { at } from '../../indicators/guards.js';
import { defaultDcaConfig, type DcaConfig } from '../../config/dca.js';
import { defaultRiskConfig, type RiskConfig } from '../../config/risk.js';
import type { SymbolFilters } from '../../exchange/types.js';
import { calculatePositionSize, type Side } from '../../risk/position-size.js';
import { detectPullback, type PullbackEntry } from './entry.js';
import { armDcaOrders, dcaLevels, dcaStopPrice, dcaTakeProfitPrice } from './levels.js';
import { clean, snap } from '../round.js';
import { computeStop, type StopLevels } from './stop.js';
import { candlesProblem } from './validate.js';
import type { DailyTrendReading, DcaContext, DcaInput, DcaOrder, DcaPlan, DcaRejectionCode, DcaResult } from './types.js';

/** Rechazo de un intento con n órdenes DCA. */
interface Rejection {
  code: DcaRejectionCode;
  reason: string;
}

/** Lo que no cambia entre intentos con distinta cantidad de órdenes. */
interface AttemptContext {
  symbol: string;
  side: Side;
  capital: number;
  filters: SymbolFilters;
  config: DcaConfig;
  /** `RiskConfig` con `riskPerTrade` = presupuesto del peor caso. */
  risk: RiskConfig;
  entry: number;
  atr: number;
  /** Price Deviation: ATR / entrada, redondeado a `fieldPctDecimals` decimales (el valor que se escribe en la app). */
  deviation: number;
  /** Stop Loss %: SL% hacia adentro a `fieldPctDecimals` decimales (el valor que se escribe en la app). */
  stopPct: number;
  /** Stop con `stopPrice` = el que arma Binance: entrada × (1 ∓ stopPct), redondeado al tick en contra (más lejos). */
  stop: StopLevels;
  /** Precio al que se cierra en el peor caso: el stop a mercado con `slippageRate` en contra (long más abajo, short más arriba). */
  stopFill: number;
}

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/**
 * Precios de la base y las n órdenes DCA: la orden k a k desviaciones de la entrada (multiplicador de desviación 1),
 * redondeados al tick en contra (long hacia arriba, short hacia abajo: más pérdida si toca el stop).
 * La base se llena a mercado: su precio es la entrada con `slippageRate` en contra (long más caro, short más barato).
 */
function orderPrices(ctx: AttemptContext, n: number): number[] {
  const sign = ctx.side === 'long' ? -1 : 1;
  const { tickSize, tickDecimals } = ctx.filters;
  const base = snap(ctx.entry * (1 - sign * ctx.risk.slippageRate), tickSize, tickDecimals, ctx.side === 'long' ? 'up' : 'down');
  const { dcaPrices } = dcaLevels(ctx.side, ctx.entry, { priceDeviation: ctx.deviation, stopLossPct: ctx.stopPct, maxDcaOrders: n }, ctx.filters);
  return [base, ...dcaPrices];
}

/** Pesos de margen: base 1, DCA k = multiplicador^k (la DCA 1 ya vale multiplicador × base, la DCA k, DCA 1 × multiplicador^(k−1)). */
function orderWeights(n: number, multiplier: number): number[] {
  return Array.from({ length: n + 1 }, (_, k) => multiplier ** k);
}

/** Margen de cada orden como lo arma Binance: base, DCA 1, y DCA k = DCA 1 × multiplicador^(k−1). */
function orderMargins(base: number, dca1: number, n: number, multiplier: number): number[] {
  return Array.from({ length: n + 1 }, (_, k) => {
    if (k === 0) return base;
    return dca1 * multiplier ** (k - 1);
  });
}

/** Pérdida de una orden si toca el stop, con comisión de entrada y de salida. */
function lossIfStopped(quantity: number, price: number, stop: number, feeRate: number): number {
  return quantity * (Math.abs(price - stop) + feeRate * (price + stop));
}

/** Órdenes que no cumplen `minQty` o `minNotional` (con la cantidad truncada), cada una con su rechazo. */
function belowMinimums(orders: readonly DcaOrder[], filters: SymbolFilters): (Rejection & { index: number })[] {
  const failures: (Rejection & { index: number })[] = [];
  for (const order of orders) {
    const name = order.kind === 'base' ? 'La orden base' : `La orden DCA ${order.index}`;
    if (order.quantity < filters.minQty) {
      failures.push({
        index: order.index,
        code: 'min_qty',
        reason: `${name} (${order.quantity}) queda por debajo de la cantidad mínima del par (${filters.minQty}).`,
      });
    } else if (order.notional < filters.minNotional) {
      failures.push({
        index: order.index,
        code: 'min_notional',
        reason: `${name} (${order.notional} USDT) queda por debajo del valor mínimo del par (${filters.minNotional} USDT).`,
      });
    }
  }
  return failures;
}

/** Plan sin los campos que dependen de la comparación entre intentos. */
type PlanBody = Omit<DcaPlan, 'dcaOrderCountLimit' | 'context' | 'symbol' | 'signalCandleOpenTime'>;

/** Márgenes redondeados a 2 decimales (lo que se escribe en la app) con sus órdenes. */
interface Layout {
  margins: number[];
  orders: DcaOrder[];
}

/**
 * Elige los márgenes de la base y la DCA 1 (a 2 decimales): primero hacia abajo, que nunca pasa del
 * presupuesto; si con eso alguna orden no llega a los mínimos del par, ese margen sube al techo.
 * Devuelve el rechazo si, aun así, no llegan.
 */
function chooseLayout(ctx: AttemptContext, n: number, prices: readonly number[], leverage: number, idealBase: number): Layout | Rejection {
  const { filters, config } = ctx;
  const floor2 = (value: number) => snap(value, 0.01, 2, 'down');
  const ceil2 = (value: number) => snap(value, 0.01, 2, 'up');
  const idealDca1 = idealBase * config.amountMultiplier;
  const layoutOf = (base: number, dca1: number): Layout => {
    const margins = orderMargins(base, dca1, n, config.amountMultiplier);
    return { margins, orders: armDcaOrders(margins, prices, leverage, filters) };
  };

  let layout = layoutOf(floor2(idealBase), floor2(idealDca1));
  const failures = belowMinimums(layout.orders, filters);
  const first = failures[0];
  if (first === undefined) return layout;

  const raiseBase = failures.some((f) => f.index === 0);
  const raiseDca = failures.some((f) => f.index > 0);
  layout = layoutOf(raiseBase ? ceil2(idealBase) : floor2(idealBase), raiseDca ? ceil2(idealDca1) : floor2(idealDca1));
  const still = belowMinimums(layout.orders, filters)[0];
  if (still !== undefined) return { code: still.code, reason: still.reason };
  return layout;
}

/** Intenta armar el plan con exactamente `n` órdenes DCA, tal como las arma Binance con los campos del bloque. */
function attempt(ctx: AttemptContext, n: number): PlanBody | Rejection {
  const { side, entry, atr, stop, stopFill, filters, config, risk } = ctx;
  const stopDistance = Math.abs(entry - stop.stopPrice);
  if (stopDistance < (n + config.minStopBeyondLastDcaAtr) * atr) {
    return {
      code: 'stop_too_close',
      reason: `Con ${n} órdenes DCA el stop (${stop.stopPrice}) queda a menos de ${n} ATR más ${config.minStopBeyondLastDcaAtr} ATR de la entrada: la última orden no se llenaría antes del stop.`,
    };
  }

  const prices = orderPrices(ctx, n);
  const weights = orderWeights(n, config.amountMultiplier);
  const weightSum = weights.reduce((sum, w) => sum + w, 0);
  // Con pesos en margen, la cantidad de la orden k es proporcional a w_k / p_k: el promedio es armónico.
  const average = weightSum / weights.reduce((sum, w, k) => sum + w / at(prices, k), 0);

  const sizing = calculatePositionSize({ capital: ctx.capital, entry: average, stop: stopFill, side, filters, config: risk });
  if (!sizing.ok) return { code: sizing.code, reason: `Con ${n} órdenes DCA: ${sizing.reason}` };

  const { leverage } = sizing;
  const idealBase = sizing.notional / leverage / weightSum;
  const layout = chooseLayout(ctx, n, prices, leverage, idealBase);
  if ('code' in layout) return { code: layout.code, reason: `Con ${n} órdenes DCA: ${layout.reason}` };
  const { margins, orders } = layout;

  // Pérdida con las cantidades sin truncar al step (conservador para el riesgo).
  const maxLossUsdt = clean(
    margins.reduce((sum, m, k) => sum + lossIfStopped((m * leverage) / at(prices, k), at(prices, k), stopFill, risk.takerFeeRate), 0),
  );
  const totalMargin = clean(margins.reduce((sum, m) => sum + m, 0));
  if (maxLossUsdt > ctx.capital * config.worstCaseRiskPct + 1e-9 || totalMargin > ctx.capital) {
    return {
      code: 'risk_budget',
      reason: `Con ${n} órdenes DCA: con los márgenes redondeados a 2 decimales que cumplen el mínimo del par, el peor caso (${maxLossUsdt} USDT) o el margen total (${totalMargin} USDT) supera el presupuesto.`,
    };
  }

  const totalQuantity = clean(orders.reduce((sum, o) => sum + o.quantity, 0));
  const totalNotional = clean(orders.reduce((sum, o) => sum + o.notional, 0));
  const worstCaseAveragePrice = snap(totalNotional / totalQuantity, filters.tickSize, filters.tickDecimals, 'nearest');

  // Se vuelve a pasar por TB-11 con el promedio final: apalancamiento y liquidación del resultado, no de la estimación.
  const finalCheck = calculatePositionSize({ capital: ctx.capital, entry: worstCaseAveragePrice, stop: stopFill, side, filters, config: risk });
  if (!finalCheck.ok) return { code: finalCheck.code, reason: `Con ${n} órdenes DCA: ${finalCheck.reason}` };

  const tpPrice = (from: number) => dcaTakeProfitPrice(side, from, config.takeProfitPct, filters);

  return {
    side,
    entryPrice: entry,
    dcaOrderCount: n,
    orders,
    totalQuantity,
    totalNotional,
    totalMargin,
    worstCaseAveragePrice,
    stopPrice: stop.stopPrice,
    takeProfitPriceFromEntry: tpPrice(entry),
    takeProfitPriceWorstCase: tpPrice(worstCaseAveragePrice),
    maxLossUsdt,
    liquidationPrice: sizing.liquidationPrice,
    leverage,
    binance: {
      priceDeviation: ctx.deviation,
      takeProfitTarget: config.takeProfitPct,
      baseOrderMargin: at(margins, 0),
      dcaOrderMargin: at(margins, 1),
      maxDcaOrders: n,
      leverage,
      priceDeviationMultiplier: 1,
      dcaOrderAmountMultiplier: config.amountMultiplier,
      startCondition: 'instant',
      stopLossPct: ctx.stopPct,
      endAfterRound: true,
      autoAddMargin: false,
    },
  };
}

/** Cuerpo del plan elegido y el rechazo del intento con una orden DCA más (`null` si ya es el máximo). */
interface Chosen {
  body: PlanBody;
  limit: Rejection | null;
}

function isRejection(result: PlanBody | Chosen | Rejection): result is Rejection {
  return 'reason' in result;
}

/**
 * Prueba de la mayor cantidad de órdenes DCA a la menor (de `maxDcaOrders` a `minDcaOrders`) y se
 * queda con la primera que arma. Devuelve el plan con el motivo por el que no hubo una más, o el
 * rechazo del último intento (el de `minDcaOrders`).
 */
function chooseOrderCount(ctx: AttemptContext): Chosen | Rejection {
  let limit: Rejection | null = null;
  for (let n = ctx.config.maxDcaOrders; n >= ctx.config.minDcaOrders; n--) {
    const result = attempt(ctx, n);
    if (!isRejection(result)) return { body: result, limit };
    limit = result;
  }
  return limit ?? { code: 'invalid_input', reason: 'No hay una cantidad de órdenes DCA para probar: revisá minDcaOrders y maxDcaOrders.' };
}

function sideForRegime(regime: Regime): Side | null {
  if (regime === 'tendencia_alcista') return 'long';
  if (regime === 'tendencia_bajista') return 'short';
  return null;
}

/** `no_entry` si la tendencia diaria no acompaña al lado (long con `alcista`, short con `bajista`); `null` si acompaña. */
function dailyTrendBlock(side: Side, dailyTrend: DailyTrendReading): DcaResult | null {
  if (dailyTrend === 'sin_datos') {
    return { status: 'no_entry', code: 'daily_trend_no_data', reason: 'Todavía no hay una lectura válida de la tendencia diaria (faltan días cerrados seguidos): no hay plan de DCA.' };
  }
  if (dailyTrend === 'ninguna') {
    return { status: 'no_entry', code: 'daily_trend_none', reason: 'La tendencia diaria (canal de 50 días) no marca ruptura: no hay plan de DCA.' };
  }
  if ((side === 'long') === (dailyTrend === 'alcista')) return null;
  return {
    status: 'no_entry',
    code: 'daily_trend_against',
    reason: `La tendencia diaria es ${dailyTrend}: no se abre un DCA ${side === 'long' ? 'long' : 'short'} en contra de ella.`,
  };
}

function reject(code: DcaRejectionCode, reason: string): DcaResult {
  return { status: 'rejected', code, reason };
}

/**
 * Detecta la entrada en retroceso y arma el plan del Futures DCA, o dice por qué no.
 * Recibe SOLO velas cerradas, de la más vieja a la más nueva (filtrar `k.x === true` le toca a quien llama).
 *
 * - Régimen alcista confirmado: long; bajista confirmado: short; cualquier otro: `no_entry`.
 * - Tendencia diaria (si `dailyTrendFilter`): el long exige `alcista` y el short `bajista`; si no, `no_entry` (`daily_trend_against` /
 *   `daily_trend_none` / `daily_trend_no_data`), una vez encontrado el retroceso.
 * - Entrada: retroceso a la zona EMA20-EMA50 de 1h con RSI y vela de confirmación (`detectPullback`).
 * - Stop: el más lejos entre la EMA50 de 4h y el último swing de 4h, alejado hasta `minStopDistancePct` de la entrada si queda más cerca.
 * - Cantidad de órdenes DCA: la mayor entre `minDcaOrders` y `maxDcaOrders` que cumple, a la vez,
 *   mínimos por orden, peor caso <= `worstCaseRiskPct` del capital y stop más allá de la última orden + margen.
 * - Orden k a k ATR de la entrada. Los márgenes (base, DCA 1 = base × m, DCA k = DCA 1 × m^(k−1)) se redondean a 2
 *   decimales y las cantidades salen como las arma Binance: margen × apalancamiento / precio, truncadas al step.
 * - Valida las velas: finitas, coherentes, en orden, con su intervalo, y las de 4h no pueden terminar después de la última de 1h.
 *
 * Los rechazos y los "sin entrada" son resultados, no excepciones.
 */
export function buildDcaPlan(
  input: DcaInput,
  config: DcaConfig = defaultDcaConfig,
  risk: RiskConfig = defaultRiskConfig,
): DcaResult {
  const { regime, dailyTrend, candles1h, candles4h, capital, filters } = input;
  const side = sideForRegime(regime);
  if (side === null) {
    return { status: 'no_entry', code: 'regime_not_trending', reason: 'El régimen confirmado no es de tendencia: no hay plan de DCA.' };
  }
  if (!isPositiveFinite(capital)) return reject('invalid_input', 'El capital tiene que ser un número mayor que cero.');
  if (candles1h.length < config.minCandles1h || candles4h.length < config.minCandles4h) {
    return reject(
      'insufficient_candles',
      `Hacen falta al menos ${config.minCandles1h} velas de 1h y ${config.minCandles4h} de 4h (hay ${candles1h.length} y ${candles4h.length}).`,
    );
  }

  const invalidCandles = candlesProblem(candles1h, candles4h);
  if (invalidCandles !== null) return reject('invalid_input', invalidCandles);

  const pullback = detectPullback(side, candles1h, config);
  if (!pullback.found) {
    if (pullback.missingData) return reject('insufficient_candles', 'Los indicadores de 1h todavía no tienen datos suficientes.');
    return { status: 'no_entry', code: 'no_pullback', reason: `Sin retroceso a la zona de las EMA en las últimas ${config.touchLookbackCandles} velas de 1h con confirmación en la última.` };
  }
  const found: PullbackEntry = pullback.entry;

  // El filtro se mira con el retroceso ya encontrado: así un `daily_trend_*` quiere decir "había setup y la tendencia diaria lo frenó".
  const trendBlock = config.dailyTrendFilter ? dailyTrendBlock(side, dailyTrend) : null;
  if (trendBlock !== null) return trendBlock;

  const stop = computeStop(side, candles4h, config, filters);
  const adx4h = at(adx(candles4h, config.adxPeriod), candles4h.length - 1);
  if (stop === null || Number.isNaN(adx4h)) {
    return reject('insufficient_candles', 'Los indicadores de 4h todavía no tienen datos suficientes.');
  }

  const signalBar = at(candles1h, candles1h.length - 1);
  const entry = snap(signalBar.close, filters.tickSize, filters.tickDecimals, 'nearest');
  const wrongSide = (price: number) => (side === 'long' ? price >= entry : price <= entry);
  if (wrongSide(stop.stopPrice)) {
    return reject('invalid_stop', `El stop (${stop.stopPrice}) queda del lado equivocado de la entrada (${entry}).`);
  }
  // Los campos de la app llevan `fieldPctDecimals` decimales: todo se calcula desde esos valores ya redondeados.
  const fieldStep = 10 ** -config.fieldPctDecimals;
  // El stop de la regla se aleja hasta `minStopDistancePct` (redondeado hacia afuera al paso del campo); nunca se acerca.
  const ruleStopPct = snap(Math.abs(entry - stop.stopPrice) / entry, fieldStep, config.fieldPctDecimals, 'down');
  const minStopPct = snap(config.minStopDistancePct, fieldStep, config.fieldPctDecimals, 'up');
  const stopPct = Math.max(ruleStopPct, minStopPct);
  const fieldStopPrice = dcaStopPrice(side, entry, stopPct, filters);
  if (wrongSide(fieldStopPrice)) {
    return reject('invalid_stop', `El Stop Loss % (${stopPct}) redondeado a ${config.fieldPctDecimals} decimales deja el stop sobre la entrada.`);
  }

  const ctx: AttemptContext = {
    symbol: filters.symbol,
    side,
    capital,
    filters,
    config,
    risk: { ...risk, riskPerTrade: config.worstCaseRiskPct },
    entry,
    atr: found.atr,
    deviation: snap(found.atr / entry, fieldStep, config.fieldPctDecimals, 'nearest'),
    stopPct,
    stop: { ...stop, stopPrice: fieldStopPrice },
    stopFill: fieldStopPrice * (1 + (side === 'long' ? -risk.slippageRate : risk.slippageRate)),
  };
  const chosen = chooseOrderCount(ctx);
  if (isRejection(chosen)) return reject(chosen.code, chosen.reason);
  return assemble(ctx, chosen, found, adx4h, signalBar.openTime);
}

/** Une el cuerpo del plan con el símbolo, el contexto explicativo y el motivo del límite. */
function assemble(
  ctx: AttemptContext,
  chosen: Chosen,
  found: PullbackEntry,
  adx4h: number,
  signalCandleOpenTime: number,
): DcaResult {
  const context: DcaContext = {
    emaFast: found.emaFast,
    emaSlow: found.emaSlow,
    rsi: found.rsi,
    atr: found.atr,
    adx4h,
    ema4h: ctx.stop.ema4h,
    swingLevel: ctx.stop.swingLevel,
    stopSource: ctx.stop.source,
  };
  const plan: DcaPlan = {
    ...chosen.body,
    symbol: ctx.symbol,
    signalCandleOpenTime,
    dcaOrderCountLimit: chosen.limit,
    context,
  };
  return { status: 'plan', plan };
}
