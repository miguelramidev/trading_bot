// Opciones y formateadores de los dos gráficos del panel de práctica (TB-46). Puro: no crea nada en el lienzo, solo arma objetos de opciones.
// El eje de tiempo y la mira nunca muestran una fecha: los formateadores devuelven `hh:mm` (sacado de `m`) para cualquier tipo de marca.
import {
  ColorType,
  LineStyle,
  type CandlestickSeriesPartialOptions,
  type ChartOptions,
  type DeepPartial,
  type LineSeriesPartialOptions,
  type CreatePriceLineOptions,
  type Time,
  type TickMarkFormatter,
  type TimeFormatterFn,
} from 'lightweight-charts';
import type { IndicatorSettings } from '../../../src/practice/contract';
import { formatPrice } from '../format/numbers';
import { barNumber } from '../format/session-time';
import type { ClockIndex } from './series-data';

/**
 * Colores de los gráficos. Lightweight Charts los pide en JavaScript: son los mismos valores que los tokens de `styles/tokens.css`
 * (`--fondo`, `--alcista`, `--bajista`, `--ema-50` naranja, `--ema-200` azul). Si se cambian allá, se cambian acá.
 */
export const CHART_COLORS = {
  background: '#10141a',
  text: '#c8cdd5',
  grid: '#1c232d',
  up: '#26a69a',
  down: '#ef5350',
  ema50: '#f5b83d',
  ema200: '#4aa3ff',
  rsi: '#b98cff',
  adx: '#ff8f6b',
  level: '#6b7686',
} as const;

/** Alto de los paneles de indicador (RSI y ADX), en píxeles; el de precio ocupa el resto del gráfico. */
export const INDICATOR_PANE_HEIGHT = { chart15m: 90, chart1h: 80 } as const;

/** Margen vacío a la derecha de la última vela, en velas. Con `fixRightEdge` es lo único que se puede ver más allá. */
export const RIGHT_OFFSET_BARS = 3;

/**
 * Ancho de cada vela al abrir, en píxeles (unas 150 velas en un gráfico de 1.200 px). Sin esto la escala de tiempo puede quedar
 * con las 1.920 velas de historia apretadas en el ancho, de menos de 1 px cada una. El CEO puede acercar y alejar con la rueda.
 */
export const INITIAL_BAR_SPACING = 8;

/** Los dos formateadores de tiempo que usan los gráficos. */
export interface TimeFormatters {
  /** Eje de tiempo: siempre `hh:mm`, sea cual sea el tipo de marca (día, mes y año devuelven la hora de esa vela). */
  readonly tick: TickMarkFormatter;
  /** Mira del gráfico de 15m: "vela +37 · 21:15". */
  readonly crosshair15m: TimeFormatterFn;
  /** Mira del gráfico de 1h: "21:00". */
  readonly crosshair1h: TimeFormatterFn;
}

/** El eje y la mira solo usan tiempos numéricos de sesión; cualquier otro tipo de `Time` cae en 0. */
const timeNumber = (time: Time): number => (typeof time === 'number' ? time : 0);

/**
 * Arma los formateadores de tiempo. `startBarT` se pide como función porque cambia al recargar la sesión.
 * La fecha ficticia del ancla (2000-01-01) no aparece nunca: nada pasa por el formateador por defecto de la librería.
 */
export function createTimeFormatters(clockIndex: ClockIndex, startBarT: () => number): TimeFormatters {
  return {
    tick: (time) => clockIndex.label(timeNumber(time)),
    crosshair15m: (time) => {
      const t = timeNumber(time);
      return `vela ${barNumber(t, startBarT())} · ${clockIndex.label(t)}`;
    },
    crosshair1h: (time) => clockIndex.label(timeNumber(time)),
  };
}

/** Opciones de un gráfico (se llama una vez por gráfico). La atribución va en el pie de la página, no dentro del gráfico. */
export function chartOptions(formatCrosshair: TimeFormatterFn, tick: TickMarkFormatter): DeepPartial<ChartOptions> {
  return {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: CHART_COLORS.background },
      textColor: CHART_COLORS.text,
      attributionLogo: false,
    },
    grid: { vertLines: { color: CHART_COLORS.grid }, horzLines: { color: CHART_COLORS.grid } },
    timeScale: { timeVisible: true, secondsVisible: false, fixRightEdge: true, rightOffset: RIGHT_OFFSET_BARS, tickMarkFormatter: tick },
    localization: { locale: 'es-PY', timeFormatter: formatCrosshair, priceFormatter: formatPrice },
  };
}

/** Velas alcistas y bajistas. */
export const candleOptions: CandlestickSeriesPartialOptions = {
  upColor: CHART_COLORS.up,
  downColor: CHART_COLORS.down,
  wickUpColor: CHART_COLORS.up,
  wickDownColor: CHART_COLORS.down,
  borderVisible: false,
};

/** Línea fina sin etiqueta de último valor (el valor va en el rótulo del panel). */
export function lineOptions(color: string): LineSeriesPartialOptions {
  return { color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false };
}

/** Línea horizontal de nivel (RSI 40 y 60, ADX 25), rotulada con el número para que el color no sea la única señal. */
export function levelLine(price: number): CreatePriceLineOptions {
  return {
    price,
    color: CHART_COLORS.level,
    lineWidth: 1,
    lineStyle: LineStyle.Dashed,
    axisLabelVisible: true,
    title: String(price),
  };
}

/** Los niveles que dibujan los paneles, desde los ajustes que manda el servidor (nunca escritos en el cliente). */
export function indicatorLevels(settings: IndicatorSettings): { rsi: number[]; adx: number[] } {
  return { rsi: [settings.rsiLongLevel, settings.rsiShortLevel], adx: [settings.adxTrendMin] };
}

/** Textos de los rótulos de cada panel, con los períodos de los ajustes ("EMA 50 (15m)", "RSI 14 (15m)", "ADX 14 (1h)"). */
export function paneTitles(settings: IndicatorSettings): {
  ema15m: [string, string];
  rsi: string;
  title1h: string;
  ema1h: [string, string];
  adx: string;
} {
  const fast = settings.emaFastPeriod;
  const slow = settings.emaSlowPeriod;
  return {
    ema15m: [`EMA ${fast} (15m)`, `EMA ${slow} (15m)`],
    rsi: `RSI ${settings.rsiPeriod} (15m)`,
    title1h: 'BTCUSDT 1h · solo velas cerradas',
    ema1h: [`EMA ${fast} (1h)`, `EMA ${slow} (1h)`],
    adx: `ADX ${settings.adxPeriod} (1h)`,
  };
}
