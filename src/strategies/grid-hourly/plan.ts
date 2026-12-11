// Plan del grid de 1h (TB-40/TB-44): rango de las últimas 24 o 48 velas de 1h, niveles del Grid neutral (`levels.ts`), cantidad mínima por orden
// y apalancamiento. Función pura: velas, lectura de 1h, capital y filtros entran; un plan, un rechazo o "sin setup" sale. Sin red, base, reloj ni logs.
import type { GridHourlyConfig } from '../../config/grid-hourly.js';
import type { RiskConfig } from '../../config/risk.js';
import { INTERVAL_MS } from '../../exchange/types.js';
import {
  EPSILON,
  maxGridsBySpacing,
  minInterval,
  profitPerGridRates,
  rangeBounds,
  roundTo,
  roundedLevels,
  snapToStep,
} from '../grid-neutral/levels.js';
import type { HourlyGridBar, HourlyGridInput, HourlyGridPlan, HourlyGridRejectionCode, HourlyGridResult } from './types.js';

const HOUR_MS = INTERVAL_MS['1h'];
/** Decimales con los que se limpian montos en USDT. */
const USDT_DECIMALS = 8;
/** Tolerancia al comparar el ancho con sus extremos: 1,5% exacto entra. */
const WIDTH_EPSILON = 1e-9;

function reject(code: HourlyGridRejectionCode, reason: string): HourlyGridResult {
  return { status: 'rejected', code, reason };
}

/** Vela con números finitos y `0 < low <= close <= high`, alineada a la hora. */
function isCoherent(bar: HourlyGridBar): boolean {
  const { openTime, high, low, close } = bar;
  const finite = [openTime, high, low, close].every(Number.isFinite);
  return finite && low > 0 && low <= close && close <= high && openTime % HOUR_MS === 0;
}

/** Velas coherentes, seguidas de a una hora y la última cerrando exactamente en `decidedAt`. */
function areValidCandles(recent: readonly HourlyGridBar[], decidedAt: number): boolean {
  const contiguous = recent.every((bar, i) => isCoherent(bar) && (i === 0 || bar.openTime - (recent[i - 1]?.openTime ?? NaN) === HOUR_MS));
  const last = recent.at(-1);
  return contiguous && last !== undefined && last.openTime + HOUR_MS === decidedAt;
}

/** Entrada que no sirve (capital o filtros inválidos); null si pasa. */
function checkInput({ capital, filters }: HourlyGridInput): HourlyGridResult | null {
  const filtersOk =
    [filters.tickSize, filters.stepSize, filters.minQty, filters.minNotional].every((v) => Number.isFinite(v) && v > 0) &&
    [filters.tickDecimals, filters.stepDecimals].every((v) => Number.isInteger(v) && v >= 0);
  if (!Number.isFinite(capital) || capital <= 0) return reject('invalid_input', 'El capital tiene que ser un número mayor que cero.');
  if (!filtersOk) return reject('invalid_input', 'Los filtros del par (tick, paso, cantidad y nocional mínimos) no son válidos.');
  return null;
}

/** Datos ya calculados que comparten las pruebas con cada cantidad de grillas. */
interface GridContext {
  input: HourlyGridInput;
  config: GridHourlyConfig;
  risk: RiskConfig;
  lower: number;
  upper: number;
  /** Cantidad por orden: no depende de la cantidad de grillas. */
  quantity: number;
  gridCapital: number;
}

/** Prueba una cantidad de grillas: el plan o el rechazo de esa cantidad. */
function evaluateGrids(ctx: GridContext, grids: number): HourlyGridPlan | { code: HourlyGridRejectionCode; reason: string } {
  const { input, config, risk, lower, upper, quantity, gridCapital } = ctx;
  const { filters } = input;
  const step = (upper - lower) / grids;

  const levels = roundedLevels(lower, step, grids, filters);
  const smallest = minInterval(levels);
  if (smallest < config.minGridSpacing * upper - EPSILON * upper) {
    return {
      code: 'range_too_narrow',
      reason: `Con ${grids} grillas, al redondear los niveles al tick el intervalo más chico (${((smallest / upper) * 100).toFixed(3)}% del techo) queda bajo el ${(config.minGridSpacing * 100).toFixed(2)}% mínimo.`,
    };
  }

  const { min: profitAtTop } = profitPerGridRates(step, lower, upper, config.makerFeeRate);
  if (profitAtTop <= config.minProfitToFeeRatio * config.makerFeeRate) {
    return {
      code: 'low_profit',
      reason: `Con ${grids} grillas la ganancia por grilla en el techo (${(profitAtTop * 100).toFixed(3)}%) no supera ${config.minProfitToFeeRatio} veces la comisión (${(config.makerFeeRate * 100).toFixed(3)}%).`,
    };
  }

  const notional = roundTo(levels.slice(0, grids).reduce((total, level) => total + quantity * level, 0), USDT_DECIMALS);
  const leverage = Math.max(1, Math.ceil(notional / gridCapital - EPSILON));
  if (leverage > risk.maxLeverage) {
    return {
      code: 'max_leverage',
      reason: `Con ${grids} grillas hace falta un apalancamiento de ${leverage}x (nocional ${notional.toFixed(2)} USDT sobre ${gridCapital.toFixed(2)} USDT) y el máximo es ${risk.maxLeverage}x.`,
    };
  }

  const riskUsdt = config.stopLossPct * gridCapital;
  return {
    symbol: filters.symbol,
    decidedAt: input.decidedAt,
    lowerPrice: lower,
    upperPrice: upper,
    rangeWidthPct: (upper - lower) / lower,
    decisionClose: input.candles1h.at(-1)?.close ?? NaN,
    grids,
    levels,
    quantityPerGrid: quantity,
    notional,
    leverage,
    gridCapitalUsdt: gridCapital,
    riskUsdt,
    stopLossUsdt: -riskUsdt,
    takeProfitUsdt: config.takeProfitPct * gridCapital,
    // Decisión 6 del CEO: el stop más la salida taker con deslizamiento de un lado entero.
    maxLossUsdt: riskUsdt + (risk.takerFeeRate + risk.slippageRate) * notional,
    makerFeeRate: config.makerFeeRate,
    hourly: input.hourly,
    rangeWindowHours: config.rangeCandles,
  };
}

/**
 * Arma el plan de un grid de 1h o dice por qué no.
 *
 * Orden: entrada válida, velas suficientes y coherentes, lectura de 1h de T (`stale_hourly`), régimen `grid` (ADX bajo),
 * rango de las últimas `rangeCandles` velas (piso hacia abajo y techo hacia arriba al tick, vela de la decisión incluida),
 * ancho dentro de `[minRangeWidth, maxRangeWidth]` (extremos incluidos) y cierre estrictamente dentro del rango.
 * Después, desde `maxGridsBySpacing` hasta `minGrids` de a una menos: separación con los niveles redondeados,
 * rentabilidad en el techo, cantidad por orden = máximo entre `minQty` y `minNotional ÷ piso` (hacia arriba al `stepSize`) y
 * apalancamiento = `ceil(nocional de los N niveles de abajo ÷ capital del grid)`, con tope `risk.maxLeverage`.
 * Si ninguna cantidad pasa, se rechaza con el último motivo. No hay chequeo de liquidación (decisión 7 del CEO).
 */
export function planHourlyGrid(input: HourlyGridInput, config: GridHourlyConfig, risk: RiskConfig): HourlyGridResult {
  const invalid = checkInput(input);
  if (invalid) return invalid;
  const { candles1h, hourly, decidedAt, capital, filters } = input;

  if (candles1h.length < config.rangeCandles) return { status: 'no_setup', code: 'insufficient_candles' };
  const recent = candles1h.slice(-config.rangeCandles);
  if (!areValidCandles(recent, decidedAt)) {
    return reject('invalid_candles', 'Las velas de 1h no son coherentes, no están seguidas o la última no cierra en la hora de la decisión.');
  }
  if (hourly.closedAt !== decidedAt) {
    return reject('stale_hourly', 'La lectura de 1h no es la de la vela que cierra en la hora de la decisión.');
  }
  if (hourly.regime !== 'grid') return { status: 'no_setup', code: 'regime_not_grid' };

  const { lower, upper } = rangeBounds(recent, filters);
  const width = (upper - lower) / lower;
  if (width < config.minRangeWidth - WIDTH_EPSILON || width > config.maxRangeWidth + WIDTH_EPSILON) {
    return { status: 'no_setup', code: 'range_width_out' };
  }
  const close = recent.at(-1)?.close ?? NaN;
  if (!(lower < close && close < upper)) return { status: 'no_setup', code: 'close_outside_range' };

  const maxGrids = maxGridsBySpacing(lower, upper, config);
  if (maxGrids < config.minGrids) {
    return reject(
      'range_too_narrow',
      `El rango es muy angosto: con grillas separadas al menos ${(config.minGridSpacing * 100).toFixed(2)}% entran ${Math.max(maxGrids, 0)} y el mínimo es ${config.minGrids}.`,
    );
  }

  const quantity = Math.max(filters.minQty, snapToStep(filters.minNotional / lower, filters.stepSize, filters.stepDecimals, 'up'));
  const ctx: GridContext = { input, config, risk, lower, upper, quantity, gridCapital: config.capitalFraction * capital };
  let failure: { code: HourlyGridRejectionCode; reason: string } = { code: 'range_too_narrow', reason: 'No se probó ninguna cantidad de grillas.' };
  for (let grids = maxGrids; grids >= config.minGrids; grids--) {
    const result = evaluateGrids(ctx, grids);
    if ('levels' in result) return { status: 'plan', plan: result };
    failure = result;
  }
  return reject(failure.code, failure.reason);
}
