// Detector de régimen de mercado sobre velas de 4h: función pura, sin red, base, reloj ni logs.
import { adx, bollinger, ema, type HlcBar } from '../indicators/index.js';
import { at } from '../indicators/guards.js';
import { defaultRegimeConfig, type RegimeConfig } from '../config/regime.js';

/** Régimen de mercado. */
export type Regime = 'lateral' | 'tendencia_alcista' | 'tendencia_bajista' | 'dudoso';

/** Vela mínima que necesita el detector (compatible con la vela de `src/market/`). */
export interface RegimeBar extends HlcBar {
  /** Apertura de la vela, en ms desde epoch (UTC). */
  openTime: number;
}

/** Valores que decidieron el régimen; NaN si todavía no hay datos suficientes. */
export interface RegimeValues {
  close: number;
  emaFast: number;
  emaSlow: number;
  adx: number;
  /** Ancho de Bollinger: (superior - inferior) / media. */
  bbWidth: number;
  /** Mediana del ancho de Bollinger en las últimas `widthMedianWindow` velas. */
  bbWidthMedian: number;
}

/** Lectura de una vela: régimen de esa vela, régimen confirmado y los valores usados. */
export interface RegimeReading {
  /** Régimen que dicen los indicadores en esta vela, sin confirmar. */
  raw: Regime;
  /** Régimen confirmado: cambia solo tras `confirmCandles` velas seguidas en el régimen nuevo. */
  confirmed: Regime;
  values: RegimeValues;
}

/** Mediana de una lista no vacía. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? at(sorted, mid) : (at(sorted, mid - 1) + at(sorted, mid)) / 2;
}

/** Mediana móvil: NaN si la ventana de `window` valores no está completa o tiene NaN. */
function rollingMedian(series: readonly number[], window: number): number[] {
  return series.map((_, i) => {
    if (i < window - 1) return NaN;
    const slice = series.slice(i - window + 1, i + 1);
    return slice.some(Number.isNaN) ? NaN : median(slice);
  });
}

/**
 * Comprueba la entrada: números finitos, `low <= close <= high` y `openTime` estrictamente
 * creciente con separación exacta de `intervalMs` (una vela repetida o faltante es un error).
 * @throws RangeError con el índice de la primera vela inválida.
 */
function validateBars(bars: readonly RegimeBar[], intervalMs: number): void {
  bars.forEach((bar, i) => {
    const fields = [bar.openTime, bar.high, bar.low, bar.close];
    if (!fields.every(Number.isFinite)) throw new RangeError(`vela ${i}: valores no finitos`);
    if (bar.high < bar.low || bar.close > bar.high || bar.close < bar.low) {
      throw new RangeError(`vela ${i}: se exige low <= close <= high`);
    }
    if (i === 0) return;
    const gap = bar.openTime - at(bars, i - 1).openTime;
    if (gap !== intervalMs) {
      throw new RangeError(`vela ${i}: openTime separado ${gap} ms de la anterior (se esperaban ${intervalMs} ms)`);
    }
  });
}

/** Clasifica una vela a partir de sus valores (sin confirmación). Con algún NaN, dudoso. */
export function classify(values: RegimeValues, config: RegimeConfig): Regime {
  const { close, emaFast, emaSlow, adx: adxValue, bbWidth, bbWidthMedian } = values;
  if ([close, emaFast, emaSlow, adxValue, bbWidth, bbWidthMedian].some(Number.isNaN)) return 'dudoso';
  if (adxValue > config.adxTrendMin) {
    if (close > emaSlow && emaFast > emaSlow) return 'tendencia_alcista';
    if (close < emaSlow && emaFast < emaSlow) return 'tendencia_bajista';
  }
  if (adxValue < config.adxRangeMax && bbWidth < bbWidthMedian) return 'lateral';
  return 'dudoso';
}

/**
 * Detecta el régimen en cada vela. Recibe SOLO velas cerradas, de la más vieja a la más nueva:
 * filtrar `k.x === true` le toca a quien llama (`src/market/`), no se puede verificar acá.
 * La lectura de la vela `t` usa solo datos hasta `t`. Hasta tener `warmupCandles` velas el
 * régimen es `dudoso`. La confirmación aplica a todo cambio (también hacia o desde `dudoso`) y
 * arranca en `dudoso`. Para que pueda haber un régimen confirmado, quien llama tiene que pasar
 * más de `warmupCandles + confirmCandles - 1` velas (con 500 justas nunca se confirma nada); el
 * bot en vivo usa 1000 velas por serie (TB-5).
 * @returns una lectura por vela, alineada con `bars`; la última es la actual.
 * @throws RangeError si alguna vela no es finita, es incoherente o rompe el orden / intervalo.
 */
export function detectRegime(bars: readonly RegimeBar[], config: RegimeConfig = defaultRegimeConfig): RegimeReading[] {
  validateBars(bars, config.candleIntervalMs);
  const closes = bars.map((bar) => bar.close);
  const emaFast = ema(closes, config.emaFastPeriod);
  const emaSlow = ema(closes, config.emaSlowPeriod);
  const adxSeries = adx(bars, config.adxPeriod);
  const width = bollinger(closes, config.bollingerPeriod, config.bollingerStdDevs).width;
  const widthMedian = rollingMedian(width, config.widthMedianWindow);

  let confirmed: Regime = 'dudoso';
  let candidate: Regime = 'dudoso';
  let streak = 0;
  return bars.map((bar, i) => {
    const values: RegimeValues = {
      close: bar.close,
      emaFast: at(emaFast, i),
      emaSlow: at(emaSlow, i),
      adx: at(adxSeries, i),
      bbWidth: at(width, i),
      bbWidthMedian: at(widthMedian, i),
    };
    const raw: Regime = i + 1 < config.warmupCandles ? 'dudoso' : classify(values, config);
    if (raw === confirmed) {
      streak = 0;
    } else {
      streak = raw === candidate ? streak + 1 : 1;
      candidate = raw;
      if (streak >= config.confirmCandles) {
        confirmed = raw;
        streak = 0;
      }
    }
    return { raw, confirmed, values };
  });
}
