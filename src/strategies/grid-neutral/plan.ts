// Plan de un Futures Grid neutral de Binance en mercado lateral (docs/strategy.md sección 2, TB-8).
// Función pura: velas, régimen, funding y configuración entran; un plan o un rechazo sale. Sin red, base, reloj ni logs.
import { defaultGridConfig, type GridConfig } from '../../config/grid.js';
import { defaultRiskConfig, type RiskConfig } from '../../config/risk.js';
import type { Funding, SymbolFilters } from '../../exchange/types.js';
import { atr, type HlcBar } from '../../indicators/index.js';
import type { RegimeReading } from '../../regime/detector.js';
import {
  calculatePositionSize,
  type PositionSizeResult,
  type RejectionCode as PositionRejectionCode,
} from '../../risk/position-size.js';

/** Datos de entrada del plan. Montos en USDT. */
export interface GridPlanInput {
  /** Capital de la etapa: es todo el margen disponible. */
  capital: number;
  /** Velas de 4h CERRADAS, de la más vieja a la más nueva (filtrar `k.x === true` le toca a quien llama). */
  candles: readonly HlcBar[];
  /** Última lectura del detector de régimen (4h); solo se acepta `confirmed === 'lateral'`. */
  regime: RegimeReading;
  /** Funding actual del par (la tasa es una fracción: 0.0001 = 0,01%). */
  funding: Pick<Funding, 'lastFundingRate'>;
  filters: SymbolFilters;
  config?: GridConfig;
  /** Se usan `maxLeverage`, `takerFeeRate`, `slippageRate`, `maintenanceMarginRate` y `minLiqToStopRatio`; `riskPerTrade` lo reemplaza `worstCaseLossBudget`. */
  riskConfig?: RiskConfig;
}

/** Datos para explicar el plan al usuario. */
export interface GridPlanContext {
  /** ADX(14) de 4h de la última vela. */
  adx: number;
  /** Ancho del rango: (techo - piso) / punto medio, como fracción. */
  rangeWidth: number;
  /** ATR de 4h con el que se pusieron los stops. */
  atr: number;
}

/** Plan listo para el bloque "Configurar en Binance" (los campos van en el orden de ese bloque). */
export interface GridPlan {
  ok: true;
  symbol: string;
  /** Rango inferior (máximo de las últimas velas redondeado hacia abajo al `tickSize`). */
  lowerPrice: number;
  /** Rango superior (redondeado hacia arriba al `tickSize`). */
  upperPrice: number;
  /** Cantidad de grillas (intervalos entre niveles). */
  grids: number;
  mode: 'arithmetic';
  leverage: number;
  marginMode: 'isolated';
  /**
   * Inversión que se carga en Binance: cantidad · suma de los N niveles de abajo / apalancamiento, hacia arriba a 2 decimales; nunca mayor que el capital.
   * Se dimensiona siempre con coeficiente 1 (el peor caso): Binance deduce la cantidad con un coeficiente ≤ 1 (0,8 según TB-3), así que la app arma igual o menos que el plan.
   */
  investment: number;
  /** Stop bottom por precio: piso - ATR, redondeado hacia abajo. */
  stopBottomPrice: number;
  /** Stop top por precio: techo + ATR, redondeado hacia arriba. */
  stopTopPrice: number;
  /** "Cerrar posiciones al detener": siempre encendido. */
  closePositionsOnStop: true;
  /**
   * Cantidad MÁXIMA por orden que Binance puede armar con esta inversión y apalancamiento (coef 1, suma de N niveles).
   * La app puede mostrar menos (coef 0,8 o N+1 niveles), nunca más. Es la que usa `maxLossUsdt`.
   */
  expectedQuantityPerOrder: number;
  /** Pérdida máxima del peor caso (el precio cruza el rango hasta un stop con todas las órdenes de ese lado llenas), con comisiones taker y el deslizamiento (`slippageRate`) en contra en el stop. */
  maxLossUsdt: number;
  /** Ganancia por grilla neta de comisión contra el piso (el mejor caso); igual a `profitPerGridRateMax`, se mantiene por compatibilidad. */
  profitPerGridRate: number;
  /** Peor caso, contra el techo: (1 - c) · paso / (techo - paso) - 2c. Es la que filtra `low_profit`. */
  profitPerGridRateMin: number;
  /** Mejor caso, contra el piso: (1 - c) · paso / piso - 2c. */
  profitPerGridRateMax: number;
  /** Ganancia por grilla en USDT: tasa · cantidad por grilla · piso (aproximada). */
  profitPerGridUsdt: number;
  /** Paso entre grillas: (techo - piso) / grillas. */
  gridStep: number;
  /** Cantidad por orden, en la moneda base, redondeada hacia abajo al `stepSize`. */
  quantityPerGrid: number;
  /** Los N+1 niveles de la grilla (piso, ..., techo), cada uno redondeado al `tickSize` como hace Binance. */
  levels: readonly number[];
  /** Comisión maker (fracción) con la que se armó el plan (`GridConfig.makerFeeRate`): la que tienen que usar los costos de `risk/`. */
  makerFeeRate: number;
  context: GridPlanContext;
}

/** Códigos propios de rechazo (los de `calculatePositionSize` también pueden salir). */
export type GridOwnRejectionCode =
  | 'invalid_input'
  | 'not_lateral'
  | 'funding_extreme'
  | 'insufficient_candles'
  | 'range_too_narrow'
  | 'min_notional_per_grid'
  | 'low_profit';

/** Código estable de rechazo. */
export type GridRejectionCode = GridOwnRejectionCode | PositionRejectionCode;

/** Rechazo con motivo para el usuario (en español). */
export interface GridRejection {
  ok: false;
  code: GridRejectionCode;
  reason: string;
}

/** Resultado: plan o rechazo. */
export type GridPlanResult = GridPlan | GridRejection;

/** Tolerancia para no perder un paso o una grilla por error de coma flotante. */
const EPSILON = 1e-9;
/** Decimales con los que se limpian montos en USDT. */
const USDT_DECIMALS = 8;

function reject(code: GridRejectionCode, reason: string): GridRejection {
  return { ok: false, code, reason };
}

function roundTo(value: number, decimals: number): number {
  return Number(value.toFixed(decimals));
}

/** Redondea a un múltiplo del paso, hacia arriba o hacia abajo, con enteros para evitar errores de coma flotante. */
function snapToStep(value: number, step: number, decimals: number, direction: 'up' | 'down'): number {
  const units = Math.round(step * 10 ** decimals);
  const ratio = (value * 10 ** decimals) / units;
  const count = direction === 'up' ? Math.ceil(ratio - EPSILON) : Math.floor(ratio + EPSILON);
  return roundTo((count * units) / 10 ** decimals, decimals);
}

/** Vela con números finitos y `0 < low <= close <= high`. */
function isCoherent(bar: HlcBar): boolean {
  const { high, low, close } = bar;
  return [high, low, close].every(Number.isFinite) && low > 0 && low <= close && close <= high;
}

/** Rechazo si la entrada no sirve o si el mercado no es apto (no lateral o funding extremo); null si pasa. */
function checkEntry(input: GridPlanInput, config: GridConfig): GridRejection | null {
  const { capital, candles, regime, funding } = input;
  if (!Number.isFinite(capital) || capital <= 0) {
    return reject('invalid_input', 'El capital tiene que ser un número mayor que cero.');
  }
  if (!Number.isFinite(funding.lastFundingRate)) {
    return reject('invalid_input', 'El funding del par no es un número válido.');
  }
  if (regime.confirmed !== 'lateral') {
    return reject('not_lateral', `El régimen confirmado es "${regime.confirmed}": el grid neutral solo se arma en mercado lateral.`);
  }
  if (Math.abs(funding.lastFundingRate) >= config.maxAbsFundingRate) {
    return reject(
      'funding_extreme',
      `El funding (${(funding.lastFundingRate * 100).toFixed(4)}%) es demasiado alto: el límite es ${(config.maxAbsFundingRate * 100).toFixed(2)}% por período.`,
    );
  }
  const needed = Math.max(config.rangeCandles, config.atrPeriod);
  if (candles.length < needed) {
    return reject('insufficient_candles', `Hacen falta al menos ${needed} velas de 4h cerradas y hay ${candles.length}.`);
  }
  const broken = candles.findIndex((c) => !isCoherent(c));
  if (broken !== -1) {
    return reject('invalid_input', `La vela ${broken} no es válida: se exige 0 < low <= close <= high con números finitos.`);
  }
  return null;
}

/** Cantidad máxima de grillas que cumple la separación mínima contra el techo (paso ÷ techo ≥ minGridSpacing), sin pasar de `maxGrids`. */
function maxGridsBySpacing(lower: number, upper: number, config: GridConfig): number {
  const bySpacing = Math.floor((upper - lower) / (upper * config.minGridSpacing) + EPSILON);
  return Math.min(bySpacing, config.maxGrids);
}

/** Evalúa un lado del peor caso con TB-11: entrada = precio promedio de las órdenes llenas de ese lado. */
function evaluateSide(
  side: 'long' | 'short',
  entry: number,
  stop: number,
  input: GridPlanInput,
  risk: RiskConfig,
): PositionSizeResult {
  return calculatePositionSize({ capital: input.capital, entry, stop, side, filters: input.filters, config: risk });
}

/** Pérdida de cerrar `quantity` desde `entry` hasta `stop`, con la comisión taker en las dos puntas. */
function lossAtStop(quantity: number, entry: number, stop: number, takerFeeRate: number): number {
  return quantity * (Math.abs(entry - stop) + takerFeeRate * (entry + stop));
}

/** Rechazos que se arreglan probando con menos grillas; el resto corta la búsqueda. */
const RETRYABLE: ReadonlySet<GridRejectionCode> = new Set<GridRejectionCode>([
  'range_too_narrow',
  'min_notional_per_grid',
  'low_profit',
]);

/** Datos ya calculados que comparten las pruebas con cada cantidad de grillas. */
interface GridContext {
  input: GridPlanInput;
  config: GridConfig;
  risk: RiskConfig;
  lower: number;
  upper: number;
  stopBottom: number;
  stopTop: number;
  /** Precio al que se cierra el lado largo en el peor caso: el stop bottom con el deslizamiento en contra (más abajo). */
  fillBottom: number;
  /** Ídem del lado corto: el stop top con el deslizamiento en contra (más arriba). */
  fillTop: number;
  atrValue: number;
}

/** Los N+1 niveles de la grilla (piso, ..., techo) con cada nivel redondeado al `tickSize`, como hace Binance. */
function roundedLevels(lower: number, step: number, grids: number, filters: SymbolFilters): number[] {
  return Array.from({ length: grids + 1 }, (_, k) =>
    snapToNearestTick(lower + k * step, filters.tickSize, filters.tickDecimals),
  );
}

/** Menor intervalo entre niveles vecinos. */
function minInterval(levels: readonly number[]): number {
  return Math.min(...levels.slice(1).map((level, k) => level - (levels[k] ?? level)));
}

/** Redondea al múltiplo más cercano del paso. */
function snapToNearestTick(value: number, tickSize: number, decimals: number): number {
  const units = Math.round(tickSize * 10 ** decimals);
  return roundTo((Math.round((value * 10 ** decimals) / units) * units) / 10 ** decimals, decimals);
}

/** La liquidación (margen aislado) tiene que quedar al menos `minLiqToStopRatio` veces más lejos que el stop. */
function liquidationTooClose(
  side: 'long' | 'short',
  entry: number,
  stop: number,
  leverage: number,
  risk: RiskConfig,
): boolean {
  const liquidation =
    side === 'long'
      ? (entry * (1 - 1 / leverage)) / (1 - risk.maintenanceMarginRate)
      : (entry * (1 + 1 / leverage)) / (1 + risk.maintenanceMarginRate);
  const wrongSide = side === 'long' ? liquidation >= entry : liquidation <= entry;
  return wrongSide || Math.abs(entry - liquidation) < risk.minLiqToStopRatio * Math.abs(entry - stop);
}

/** Pérdida de un lado en el peor caso: cada orden llena en su nivel (ya redondeado al tick) y el precio llega al stop. */
function sideLoss(levels: readonly number[], quantity: number, stop: number, takerFeeRate: number): number {
  return levels.reduce((total, level) => total + lossAtStop(quantity, level, stop, takerFeeRate), 0);
}

/**
 * Apalancamiento, inversión y cantidad por orden para una cantidad objetivo `target`:
 * apalancamiento = menor entero que hace entrar la inversión en el capital; inversión = objetivo · suma / apalancamiento
 * hacia arriba a 2 decimales (tope: el capital). `quantity` es la cantidad máxima que Binance puede armar con esa
 * inversión; `maxLoss` es la pérdida del peor lado con esa cantidad, orden por orden.
 */
function sizeOrders(ctx: GridContext, levels: readonly number[], sumLevels: number, target: number) {
  const { input, risk, fillBottom, fillTop } = ctx;
  const { capital, filters } = input;
  const leverage = Math.max(1, Math.ceil((target * sumLevels) / capital - EPSILON));
  const investment = Math.min(snapToStep((target * sumLevels) / leverage, 0.01, 2, 'up'), capital);
  const quantity = Math.min(
    target,
    snapToStep((investment * leverage) / sumLevels, filters.stepSize, filters.stepDecimals, 'down'),
  );
  const maxLoss = Math.max(
    sideLoss(levels.slice(0, -1), quantity, fillBottom, risk.takerFeeRate),
    sideLoss(levels.slice(1), quantity, fillTop, risk.takerFeeRate),
  );
  return { leverage, investment, quantity, maxLoss };
}

/** Prueba una cantidad de grillas: devuelve el plan o el rechazo de esa cantidad. */
function evaluateGrids(ctx: GridContext, grids: number): GridPlanResult {
  const { input, config, risk, lower, upper, stopBottom, stopTop, fillBottom, fillTop } = ctx;
  const { capital, filters } = input;
  const mid = (lower + upper) / 2;
  const step = (upper - lower) / grids;

  const levels = roundedLevels(lower, step, grids, filters);
  const smallestInterval = minInterval(levels);
  if (smallestInterval < config.minGridSpacing * upper - EPSILON * upper) {
    return reject(
      'range_too_narrow',
      `Con ${grids} grillas, al redondear los niveles al tick el intervalo más chico (${smallestInterval.toFixed(filters.tickDecimals)}, ${((smallestInterval / upper) * 100).toFixed(3)}% del techo) queda bajo el ${(config.minGridSpacing * 100).toFixed(2)}% mínimo.`,
    );
  }

  const longEntry = mid - step / 2;
  const shortEntry = mid + step / 2;
  const long = evaluateSide('long', longEntry, fillBottom, input, risk);
  if (!long.ok) return long;
  const short = evaluateSide('short', shortEntry, fillTop, input, risk);
  if (!short.ok) return short;

  // Binance deduce la cantidad de la inversión: cantidad = inversión · apalancamiento · coef / suma(niveles), con
  // coef <= 1 y N o N+1 niveles (TB-3 no lo aclara). La cantidad MÁXIMA posible usa coef = 1 y la suma más chica,
  // los N niveles de abajo; el plan se dimensiona para que esa cantidad no pase de la que entra en el riesgo.
  const sumLevels = levels.slice(0, grids).reduce((total, level) => total + level, 0);
  const wanted = Math.min(long.quantity, short.quantity) / grids;
  const affordable = (capital * risk.maxLeverage) / sumLevels;
  const budget = capital * config.worstCaseLossBudget;
  let target = snapToStep(Math.min(wanted, affordable), filters.stepSize, filters.stepDecimals, 'down');
  let sizing = sizeOrders(ctx, levels, sumLevels, target);
  while (sizing.maxLoss > budget + EPSILON && sizing.quantity >= filters.minQty) {
    target = snapToStep(target - filters.stepSize, filters.stepSize, filters.stepDecimals, 'down');
    sizing = sizeOrders(ctx, levels, sumLevels, target);
  }
  const { leverage, investment, quantity, maxLoss } = sizing;
  if (quantity < filters.minQty || quantity * lower < filters.minNotional - EPSILON) {
    return reject(
      'min_notional_per_grid',
      `Con este capital no alcanzan ${grids} grillas: cada orden tiene que valer al menos ${filters.minNotional} USDT (mínimo del par) y la cantidad por grilla sale muy chica.`,
    );
  }

  const profitPerGridRateMax = (1 - config.makerFeeRate) * (step / lower) - 2 * config.makerFeeRate;
  const profitPerGridRateMin = (1 - config.makerFeeRate) * (step / (upper - step)) - 2 * config.makerFeeRate;
  if (profitPerGridRateMin <= config.minProfitToFeeRatio * config.makerFeeRate) {
    return reject(
      'low_profit',
      `Con ${grids} grillas la ganancia por grilla en el techo (${(profitPerGridRateMin * 100).toFixed(3)}%) no supera ${config.minProfitToFeeRatio} veces la comisión (${(config.makerFeeRate * 100).toFixed(3)}%): las grillas quedan muy juntas.`,
    );
  }

  if (liquidationTooClose('long', longEntry, fillBottom, leverage, risk)) {
    return reject('liquidation_too_close', 'Con este apalancamiento la liquidación del lado largo queda demasiado cerca del stop bottom.');
  }
  if (liquidationTooClose('short', shortEntry, fillTop, leverage, risk)) {
    return reject('liquidation_too_close', 'Con este apalancamiento la liquidación del lado corto queda demasiado cerca del stop top.');
  }

  return {
    ok: true,
    symbol: filters.symbol,
    lowerPrice: lower,
    upperPrice: upper,
    grids,
    mode: 'arithmetic',
    leverage,
    marginMode: 'isolated',
    investment,
    stopBottomPrice: stopBottom,
    stopTopPrice: stopTop,
    closePositionsOnStop: true,
    expectedQuantityPerOrder: quantity,
    maxLossUsdt: roundTo(maxLoss, USDT_DECIMALS),
    profitPerGridRate: profitPerGridRateMax,
    profitPerGridRateMin,
    profitPerGridRateMax,
    profitPerGridUsdt: roundTo(profitPerGridRateMax * quantity * lower, USDT_DECIMALS),
    gridStep: roundTo(step, USDT_DECIMALS),
    quantityPerGrid: quantity,
    levels,
    makerFeeRate: config.makerFeeRate,
    context: { adx: input.regime.values.adx, rangeWidth: (upper - lower) / mid, atr: ctx.atrValue },
  };
}

/**
 * Arma el plan de un Futures Grid neutral o lo rechaza con motivo.
 *
 * - Solo con régimen lateral confirmado y |funding| < `maxAbsFundingRate`.
 * - Rango: máximo y mínimo de las últimas `rangeCandles` velas, redondeados hacia afuera al `tickSize`.
 * - Grillas aritméticas, paso = (techo - piso) / N. N máximo con paso ÷ techo ≥ `minGridSpacing`.
 * - Stops: ATR(`atrPeriod`) por fuera de cada extremo, redondeados hacia afuera.
 * - Peor caso por lado: el precio cruza todo el rango hasta el stop con las N órdenes de ese lado llenas.
 *   El stop se cierra a mercado, con `slippageRate` en contra (stop bottom más abajo, stop top más arriba).
 *   Largo: entrada promedio = punto medio - paso/2 (niveles piso..techo-paso). Corto: punto medio + paso/2.
 *   Se llama a `calculatePositionSize` con `riskPerTrade = worstCaseLossBudget` y se toma el lado con
 *   menos cantidad. La cantidad por grilla = ese total / N, hacia abajo al `stepSize`.
 * - Separación: con los niveles redondeados al tick, el intervalo más chico tiene que ser >= `minGridSpacing` × techo.
 * - Inversión y apalancamiento (lo que se carga en Binance): apalancamiento = menor entero que hace entrar la
 *   cantidad en el capital; inversión = cantidad · suma de los N niveles de abajo (redondeados al tick) / apalancamiento, hacia arriba a
 *   2 decimales (tope: el capital). Así Binance no puede armar órdenes más grandes con ninguna lectura de la fórmula.
 *   `maxLossUsdt` suma la pérdida orden por orden con los niveles redondeados; si pasa del presupuesto se baja la cantidad un paso.
 * - Si la orden más barata (en el piso) no llega a `minQty` o `minNotional`, o falla la separación o la
 *   rentabilidad, se resta una grilla y se repite; por debajo de `minGrids` se rechaza con el último motivo.
 * - Filtro de rentabilidad: la ganancia por grilla neta en el techo (la peor) > `minProfitToFeeRatio` × comisión maker.
 * - Se rechaza con `liquidation_too_close` si, con el apalancamiento final, la liquidación queda cerca del stop.
 *
 * Los rechazos se devuelven como resultado (`ok: false`), no como excepción.
 */
export function planGridNeutral(input: GridPlanInput): GridPlanResult {
  const config = input.config ?? defaultGridConfig;
  const risk: RiskConfig = { ...(input.riskConfig ?? defaultRiskConfig), riskPerTrade: config.worstCaseLossBudget };
  const invalid = checkEntry(input, config);
  if (invalid) return invalid;

  const { candles, filters } = input;
  const recent = candles.slice(-config.rangeCandles);
  const lower = snapToStep(Math.min(...recent.map((c) => c.low)), filters.tickSize, filters.tickDecimals, 'down');
  const upper = snapToStep(Math.max(...recent.map((c) => c.high)), filters.tickSize, filters.tickDecimals, 'up');
  const atrValue = atr(candles, config.atrPeriod).at(-1);
  if (atrValue === undefined || !Number.isFinite(atrValue) || atrValue <= 0) {
    return reject('invalid_input', 'No se pudo calcular el ATR con las velas recibidas.');
  }
  const stopBottom = snapToStep(lower - atrValue * config.stopAtrMultiple, filters.tickSize, filters.tickDecimals, 'down');
  const stopTop = snapToStep(upper + atrValue * config.stopAtrMultiple, filters.tickSize, filters.tickDecimals, 'up');
  if (!(lower > 0) || stopBottom <= 0 || upper <= lower) {
    return reject('invalid_input', 'El rango de precios no es válido (piso, techo o stop bottom no positivos, o rango sin ancho).');
  }

  const maxGrids = maxGridsBySpacing(lower, upper, config);
  if (maxGrids < config.minGrids) {
    return reject(
      'range_too_narrow',
      `El rango es muy angosto: con grillas separadas al menos ${(config.minGridSpacing * 100).toFixed(2)}% entran ${Math.max(maxGrids, 0)} y el mínimo es ${config.minGrids}.`,
    );
  }

  // Deslizamiento en contra solo en el stop: las órdenes de la grilla son límite y se llenan a su precio.
  const fillBottom = stopBottom * (1 - risk.slippageRate);
  const fillTop = stopTop * (1 + risk.slippageRate);
  const ctx: GridContext = { input, config, risk, lower, upper, stopBottom, stopTop, fillBottom, fillTop, atrValue };
  let failure: GridRejection = reject('range_too_narrow', 'No se probó ninguna cantidad de grillas.');
  for (let grids = maxGrids; grids >= config.minGrids; grids--) {
    const result = evaluateGrids(ctx, grids);
    if (result.ok || !RETRYABLE.has(result.code)) return result;
    failure = result;
  }
  return failure;
}
