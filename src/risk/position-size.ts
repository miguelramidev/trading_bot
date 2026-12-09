// Tamaño de posición y apalancamiento mínimo según el stop (TB-11). Función pura: sin red, base, reloj ni logs.
import type { RiskConfig } from '../config/risk.js';
import type { SymbolFilters } from '../exchange/types.js';

/** Lado de la operación. */
export type Side = 'long' | 'short';

/** Datos de la operación. Montos en USDT. */
export interface PositionSizeInput {
  /** Capital de la etapa: es todo el margen disponible. */
  capital: number;
  entry: number;
  stop: number;
  side: Side;
  filters: SymbolFilters;
  config: RiskConfig;
}

/** Posición calculada. */
export interface PositionSizeSuccess {
  ok: true;
  /** Cantidad en la moneda base, redondeada hacia abajo al `stepSize`. */
  quantity: number;
  /** cantidad × entrada, en USDT. */
  notional: number;
  /** Apalancamiento mínimo, entero, entre 1 y `maxLeverage`. */
  leverage: number;
  /** Margen aislado que usa la posición: notional / apalancamiento. */
  margin: number;
  /** Pérdida real si toca el stop, con comisiones de entrada y salida. Nunca supera capital × riskPerTrade. */
  riskUsdt: number;
  /** Precio estimado de liquidación (margen aislado), redondeado al `tickSize` hacia la entrada (conservador). */
  liquidationPrice: number;
}

/** Códigos estables de rechazo. */
export type RejectionCode =
  | 'invalid_input'
  | 'invalid_stop'
  | 'min_qty'
  | 'min_notional'
  | 'max_leverage'
  | 'liquidation_too_close';

/** Rechazo con motivo para el usuario (en español). */
export interface PositionSizeRejection {
  ok: false;
  code: RejectionCode;
  reason: string;
}

/** Resultado: posición o rechazo. */
export type PositionSizeResult = PositionSizeSuccess | PositionSizeRejection;

/** Tolerancia para no perder un paso o un apalancamiento por error de coma flotante. */
const EPSILON = 1e-9;
/** Decimales con los que se limpian montos en USDT. */
const USDT_DECIMALS = 8;

function reject(code: RejectionCode, reason: string): PositionSizeRejection {
  return { ok: false, code, reason };
}

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function roundTo(value: number, decimals: number): number {
  return Number(value.toFixed(decimals));
}

/** Pasa un tamaño de paso a unidades enteras de 10^-decimals (0.001 con 3 decimales da 1). */
function stepUnits(step: number, decimals: number): number {
  return Math.round(step * 10 ** decimals);
}

/** Redondea a un múltiplo del paso hacia arriba (`up`) o hacia abajo (`down`), con enteros para evitar errores de coma flotante. */
function snapToStep(value: number, step: number, decimals: number, direction: 'up' | 'down'): number {
  const units = stepUnits(step, decimals);
  const ratio = (value * 10 ** decimals) / units;
  const count = direction === 'up' ? Math.ceil(ratio - EPSILON) : Math.floor(ratio + EPSILON);
  return roundTo((count * units) / 10 ** decimals, decimals);
}

function validateInput({ capital, entry, stop, side }: PositionSizeInput): PositionSizeRejection | null {
  if (side !== 'long' && side !== 'short') {
    return reject('invalid_input', 'El lado de la operación tiene que ser "long" o "short".');
  }
  if (!isPositiveFinite(capital)) {
    return reject('invalid_input', 'El capital tiene que ser un número mayor que cero.');
  }
  if (!isPositiveFinite(entry) || !isPositiveFinite(stop)) {
    return reject('invalid_input', 'La entrada y el stop tienen que ser precios mayores que cero.');
  }
  if (stop === entry) {
    return reject('invalid_stop', 'El stop no puede ser igual a la entrada.');
  }
  if (side === 'long' && stop > entry) {
    return reject('invalid_stop', 'En una operación larga el stop tiene que estar por debajo de la entrada.');
  }
  if (side === 'short' && stop < entry) {
    return reject('invalid_stop', 'En una operación corta el stop tiene que estar por encima de la entrada.');
  }
  return null;
}

/** Liquidación exacta en margen aislado, sin escalones: largo `E·(1 − 1/apal)/(1 − mmr)`, corto `E·(1 + 1/apal)/(1 + mmr)`. */
function estimateLiquidation(entry: number, side: Side, leverage: number, mmr: number): number {
  return side === 'long' ? (entry * (1 - 1 / leverage)) / (1 - mmr) : (entry * (1 + 1 / leverage)) / (1 + mmr);
}

/**
 * Calcula cuánto abrir para arriesgar un monto fijo en USDT, con el menor apalancamiento posible.
 *
 * - Pérdida al tocar el stop = q·|entrada − stop| + q·entrada·fee + q·stop·fee, igualada a
 *   `capital × riskPerTrade`; de ahí sale `q`, que se redondea hacia abajo al `stepSize`.
 * - Apalancamiento = `ceil(notional / capital)`, mínimo 1; se rechaza si supera `maxLeverage`.
 * - Se rechaza si la liquidación queda a menos de `minLiqToStopRatio` veces la distancia al stop.
 *
 * Los rechazos se devuelven como resultado (`ok: false`), no como excepción.
 */
export function calculatePositionSize(input: PositionSizeInput): PositionSizeResult {
  const invalid = validateInput(input);
  if (invalid) return invalid;

  const { capital, entry, stop, side, filters, config } = input;
  const stopDistance = Math.abs(entry - stop);
  const lossPerUnit = stopDistance + config.takerFeeRate * (entry + stop);
  const riskBudget = capital * config.riskPerTrade;

  const quantity = snapToStep(riskBudget / lossPerUnit, filters.stepSize, filters.stepDecimals, 'down');
  if (quantity < filters.minQty) {
    return reject(
      'min_qty',
      `La cantidad (${quantity}) queda por debajo del mínimo del par (${filters.minQty}): el riesgo por operación es muy chico para este stop.`,
    );
  }

  const notional = roundTo(quantity * entry, USDT_DECIMALS);
  if (notional < filters.minNotional) {
    return reject(
      'min_notional',
      `El valor de la posición (${notional} USDT) queda por debajo del mínimo del par (${filters.minNotional} USDT).`,
    );
  }

  const leverage = Math.max(1, Math.ceil(notional / capital - EPSILON));
  if (leverage > config.maxLeverage) {
    return reject(
      'max_leverage',
      `Hace falta ${leverage}x de apalancamiento y el máximo permitido es ${config.maxLeverage}x.`,
    );
  }

  const rawLiquidation = estimateLiquidation(entry, side, leverage, config.maintenanceMarginRate);
  // Largo: la liquidación está debajo de la entrada, y "hacia la entrada" es subir. Corto: al revés.
  const liquidationPrice = snapToStep(
    rawLiquidation,
    filters.tickSize,
    filters.tickDecimals,
    side === 'long' ? 'up' : 'down',
  );
  const liquidationDistance = Math.abs(entry - liquidationPrice);
  const wrongSide = side === 'long' ? liquidationPrice >= entry : liquidationPrice <= entry;
  if (wrongSide || liquidationDistance < config.minLiqToStopRatio * stopDistance) {
    return reject(
      'liquidation_too_close',
      `La liquidación estimada (${liquidationPrice}) queda demasiado cerca de la entrada: tiene que estar al menos ${config.minLiqToStopRatio} veces más lejos que el stop.`,
    );
  }

  const margin = roundTo(notional / leverage, USDT_DECIMALS);
  const riskUsdt = roundTo(quantity * lossPerUnit, USDT_DECIMALS);
  // Defensa ante filtros o configuración degenerados (sin pasar por Zod): nunca un `ok` con NaN.
  // La liquidación puede ser 0 (largo 1x sin margen de mantenimiento: no se liquida), por eso solo se exige >= 0.
  const positives = [quantity, notional, leverage, margin, riskUsdt];
  if (!positives.every(isPositiveFinite) || !Number.isFinite(liquidationPrice) || liquidationPrice < 0) {
    return reject('invalid_input', 'No se pudo calcular la posición: revisá los filtros del par y la configuración de riesgo.');
  }

  return { ok: true, quantity, notional, leverage, margin, riskUsdt, liquidationPrice };
}
