// Series sintéticas determinísticas de velas de 1h y 4h para probar el asesor de Futures DCA (TB-7).
// No hay red ni azar: cada serie sale de una fórmula, así que siempre da las mismas velas.
import type { DcaBar } from '../../../src/strategies/dca/types.js';
import type { SymbolFilters } from '../../../src/exchange/types.js';

export const HOUR_MS = 3_600_000;
export const FOUR_HOURS_MS = 14_400_000;
/** Apertura de la primera vela: 2024-01-01T00:00:00Z. */
export const T0 = Date.UTC(2024, 0, 1);
/** Cierre de la última vela de 1h por defecto (300 velas desde T0): la última de 4h termina justo ahí. */
export const END_1H = T0 + 300 * HOUR_MS;

/** Filtros de un par parecido a SOLUSDT. */
export const solFilters: SymbolFilters = {
  symbol: 'SOLUSDT',
  tickSize: 0.01,
  tickDecimals: 2,
  stepSize: 0.01,
  stepDecimals: 2,
  minQty: 0.01,
  minNotional: 5,
};

export interface HourlyOptions {
  /** Cantidad de velas. */
  count?: number;
  /** 1 sube (alcista), -1 baja (bajista). */
  direction?: 1 | -1;
  /** Velas de retroceso antes de la última. */
  pullbackBars?: number;
  /** Cuánto retrocede cada vela de retroceso. */
  pullbackStep?: number;
  /** Cuánto sube (o baja) la vela de confirmación. */
  lastMove?: number;
  /** Mecha hacia cada lado. */
  wick?: number;
}

/** Tendencia con ruido par/impar, un retroceso al final y una última vela de confirmación. */
export function hourlySeries(options: HourlyOptions = {}): DcaBar[] {
  const { count = 300, direction = 1, pullbackBars = 10, pullbackStep = 0.5, lastMove = 0.3, wick = 0.3 } = options;
  const trendBars = count - pullbackBars - 1;
  const closes: number[] = [];
  for (let i = 0; i < trendBars; i++) closes.push(100 + direction * i * 0.2 + (i % 2 === 0 ? 0.15 : -0.15));
  for (let j = 1; j <= pullbackBars; j++) {
    closes.push(closes[trendBars - 1]! - direction * j * pullbackStep);
  }
  closes.push(closes[closes.length - 1]! + direction * lastMove);
  return closes.map((close, i) => {
    const open = i === 0 ? close : closes[i - 1]!;
    return {
      openTime: T0 + i * HOUR_MS,
      open,
      high: Math.max(open, close) + wick,
      low: Math.min(open, close) - wick,
      close,
    };
  });
}

export interface FourHourOptions {
  count?: number;
  /** Cuándo termina la última vela de 4h (por defecto, el cierre de la última de 1h de `hourlySeries()`). */
  endTime?: number;
  direction?: 1 | -1;
  /** Si es mayor que 0, las últimas 5 velas se alejan de la tendencia esta cantidad (un swing profundo). */
  swingDepth?: number;
  /** Mecha hacia cada lado. */
  wick?: number;
}

/** Tendencia de 4h; con `swingDepth` el mínimo (o máximo) reciente queda más lejos que la EMA50. */
export function fourHourSeries(options: FourHourOptions = {}): DcaBar[] {
  const { count = 100, direction = 1, swingDepth = 0, wick = 1, endTime = END_1H } = options;
  return Array.from({ length: count }, (_, i) => {
    const close = 100 + direction * i * 0.6;
    const open = close - direction * 0.3;
    const deep = swingDepth > 0 && i === count - 5 ? swingDepth : 0;
    return {
      openTime: endTime - (count - i) * FOUR_HOURS_MS,
      open,
      high: Math.max(open, close) + wick + (direction === -1 ? deep : 0),
      low: Math.min(open, close) - wick - (direction === 1 ? deep : 0),
      close,
    };
  });
}

/** Espejo de una serie alrededor de `axis`: lo que era alcista pasa a bajista (precio nuevo = axis - precio). */
export function mirror(bars: readonly DcaBar[], axis = 300): DcaBar[] {
  return bars.map((bar) => ({
    openTime: bar.openTime,
    open: axis - bar.open,
    high: axis - bar.low,
    low: axis - bar.high,
    close: axis - bar.close,
  }));
}

/**
 * 4h plano en `level` con mecha de `wick`: la EMA50 queda en `level`, el mínimo reciente en
 * `level - wick` y el máximo reciente en `level + wick`. `spikeFromEnd` mete una mecha profunda
 * (hacia abajo y hacia arriba, `spike`) en esa vela contando desde el final (1 = la última).
 */
export function flatFourHourSeries(level: number, wick = 0.5, options: { count?: number; spike?: number; spikeFromEnd?: number; endTime?: number } = {}): DcaBar[] {
  const { count = 100, spike = 0, spikeFromEnd = 1, endTime = END_1H } = options;
  return Array.from({ length: count }, (_, i) => {
    const extra = spike > 0 && i === count - spikeFromEnd ? spike : 0;
    return {
      openTime: endTime - (count - i) * FOUR_HOURS_MS,
      open: level,
      high: level + wick + extra,
      low: level - wick - extra,
      close: level,
    };
  });
}

/** Cambia el cierre de la vela `index` (y su máximo y mínimo para que siga siendo coherente). */
export function withClose(bars: readonly DcaBar[], index: number, close: number): DcaBar[] {
  return bars.map((bar, i) =>
    i === index ? { ...bar, close, high: Math.max(bar.high, close), low: Math.min(bar.low, close) } : bar,
  );
}
