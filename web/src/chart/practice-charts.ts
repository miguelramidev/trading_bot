// Controlador de los dos gráficos del panel de práctica (TB-46): esconde Lightweight Charts detrás de una interfaz chica.
// Es el único archivo (con `chart-options.ts` y `series-data.ts`) que importa `lightweight-charts`. Las velas no pasan por React:
// el orquestador de la sesión llama `reset` y `append`, y los rótulos de cada panel se actualizan directo en el DOM.
// No se prueba en Vitest (necesita un lienzo real): su lógica está en `chart-options.ts` y `series-data.ts`, y lo visual lo prueba el prototipo (Parte 0) y el tester en el navegador.
import {
  CandlestickSeries,
  LineSeries,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type ISeriesMarkersPluginApi,
  type MouseEventParams,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { Bar15m, Bar1h, IndicatorSettings, SessionDelta, SessionView } from '../../../src/practice/contract';
import { formatIndicator, formatPrice } from '../format/numbers';
import {
  CHART_COLORS,
  INDICATOR_PANE_HEIGHT,
  INITIAL_BAR_SPACING,
  RIGHT_OFFSET_BARS,
  candleOptions,
  chartOptions,
  createTimeFormatters,
  indicatorLevels,
  levelLine,
  lineOptions,
  paneTitles,
} from './chart-options';
import { createClockIndex, toCandle, toPoint, toSeries15m, toSeries1h, type LinePoint, type Series15m, type Series1h } from './series-data';

/**
 * Desde cuántas velas de 15m en un `append` se usa `setData` con la serie completa en lugar de `update()` vela por vela.
 * Por debajo del umbral `update()` es lo normal (a 20 velas/s el prototipo midió p95 de 3,5 ms). Decisión del PM: el prototipo no midió
 * lotes de 672 velas, así que el umbral queda configurable (`PracticeChartsOptions.setDataThreshold`) hasta medirlos.
 */
export const DEFAULT_SET_DATA_THRESHOLD = 200;

/** Cuántas velas de distancia al borde derecho se siguen contando como "siguiendo la última vela". */
const FOLLOW_TOLERANCE_BARS = 1;
const SECONDS_PER_HOUR = 3600;

/** Estilo de las capas de rótulos: lo mínimo para que floten sobre el panel sin tapar el mouse. Los colores del texto los pone el CSS de la página. */
const LEGEND_STYLE = 'position:absolute;left:8px;top:4px;z-index:3;font-size:12px;line-height:16px;pointer-events:none;';

/** Opciones del controlador. */
export interface PracticeChartsOptions {
  /** Ver `DEFAULT_SET_DATA_THRESHOLD`. */
  readonly setDataThreshold?: number;
}

/** Lo que el orquestador y la pantalla usan de los gráficos. */
export interface PracticeCharts {
  /** Carga la sesión entera (`setData` en todas las series), pone los marcadores "Inicio" y "Última cerrada" y sigue la última vela. */
  reset(view: SessionView): void;
  /** Agrega las velas que cerraron en un avance: `update()` por vela (o `setData` si el lote pasa el umbral). */
  append(appended: SessionDelta['appended']): void;
  /** Vuelve a la última vela en los dos gráficos (atajo R). */
  recenter(): void;
  /** Avisa cuando el CEO se va hacia atrás (`false`) o vuelve al borde (`true`). Devuelve la función para dejar de escuchar. */
  onFollowChange(callback: (following: boolean) => void): () => void;
  /** Quita los gráficos y los oyentes. */
  destroy(): void;
}

/** Capa HTML de un panel: filas de celdas de texto que se actualizan sin pasar por React. */
interface Legend {
  readonly cells: HTMLElement[][];
}

function createLegend(chart: IChartApi, paneIndex: number, rows: readonly (readonly (string | undefined)[])[], className: string): Legend | null {
  const pane = chart.panes()[paneIndex]?.getHTMLElement();
  if (!pane) return null;
  if (getComputedStyle(pane).position === 'static') pane.style.position = 'relative';
  const layer = document.createElement('div');
  layer.className = className;
  layer.style.cssText = LEGEND_STYLE;
  const cells = rows.map((row) => {
    const rowEl = document.createElement('div');
    const rowCells = row.map((color) => {
      const cell = document.createElement('span');
      cell.style.marginRight = '12px';
      if (color) cell.style.color = color;
      rowEl.appendChild(cell);
      return cell;
    });
    layer.appendChild(rowEl);
    return rowCells;
  });
  pane.appendChild(layer);
  return { cells };
}

function setCell(legend: Legend | null, row: number, col: number, text: string): void {
  const cell = legend?.cells[row]?.[col];
  if (cell) cell.textContent = text;
}

/** "EMA 50 (15m) 67.100,00", o solo el título si la línea todavía no tiene valor. */
function titled(title: string, value: number | undefined, format: (n: number) => string): string {
  return value === undefined ? title : `${title} ${format(value)}`;
}

/** Valor de un punto de línea, o `undefined` si es un punto vacío. */
function valueOf(point: LinePoint | undefined): number | undefined {
  return point !== undefined && 'value' in point ? point.value : undefined;
}

/** Posición de la mira de un gráfico en el otro: la vela de 1h cuya hora contiene a la de 15m (con el ancla a medianoche caen en múltiplos de 3600). */
const hourOf = (t: number): number => Math.floor(t / SECONDS_PER_HOUR) * SECONDS_PER_HOUR;

const timeNumber = (time: Time): number => (typeof time === 'number' ? time : 0);

/** Crea los dos gráficos (15m y 1h, cuatro paneles) dentro de los contenedores. Los períodos y niveles salen de `settings`. */
export function createPracticeCharts(
  el: { chart15m: HTMLElement; chart1h: HTMLElement },
  settings: IndicatorSettings,
  options: PracticeChartsOptions = {},
): PracticeCharts {
  const setDataThreshold = options.setDataThreshold ?? DEFAULT_SET_DATA_THRESHOLD;
  const titles = paneTitles(settings);
  const levels = indicatorLevels(settings);

  // Datos acumulados: hacen falta para `setData` por lotes y para leer los valores bajo la mira.
  let startBarT = 0;
  let s15: Series15m = { candles: [], emaFast: [], emaSlow: [], rsi: [] };
  let s1h: Series1h = { candles: [], emaFast: [], emaSlow: [], adx: [] };
  const index15 = new Map<number, number>();
  const index1h = new Map<number, number>();
  const clockIndex = createClockIndex();
  const formatters = createTimeFormatters(clockIndex, () => startBarT);

  const chart15 = createChart(el.chart15m, chartOptions(formatters.crosshair15m, formatters.tick));
  const chart1h = createChart(el.chart1h, chartOptions(formatters.crosshair1h, formatters.tick));

  const candles15 = chart15.addSeries(CandlestickSeries, candleOptions, 0);
  const emaFast15 = chart15.addSeries(LineSeries, lineOptions(CHART_COLORS.ema50), 0);
  const emaSlow15 = chart15.addSeries(LineSeries, lineOptions(CHART_COLORS.ema200), 0);
  const rsi = chart15.addSeries(LineSeries, lineOptions(CHART_COLORS.rsi), 1);
  const candles1h = chart1h.addSeries(CandlestickSeries, candleOptions, 0);
  const emaFast1h = chart1h.addSeries(LineSeries, lineOptions(CHART_COLORS.ema50), 0);
  const emaSlow1h = chart1h.addSeries(LineSeries, lineOptions(CHART_COLORS.ema200), 0);
  const adx = chart1h.addSeries(LineSeries, lineOptions(CHART_COLORS.adx), 1);

  for (const level of levels.rsi) rsi.createPriceLine(levelLine(level));
  for (const level of levels.adx) adx.createPriceLine(levelLine(level));
  chart15.panes()[1]?.setHeight(INDICATOR_PANE_HEIGHT.chart15m);
  chart1h.panes()[1]?.setHeight(INDICATOR_PANE_HEIGHT.chart1h);

  const markers15: ISeriesMarkersPluginApi<Time> = createSeriesMarkers(candles15, []);
  const markers1h: ISeriesMarkersPluginApi<Time> = createSeriesMarkers(candles1h, []);

  // Rótulos de cada panel (capas HTML): título, OHLC y valores bajo la mira.
  const legend15 = createLegend(chart15, 0, [[undefined], [undefined], [CHART_COLORS.ema50, CHART_COLORS.ema200]], 'chart-legend chart-legend--price-15m');
  const legendRsi = createLegend(chart15, 1, [[CHART_COLORS.rsi]], 'chart-legend chart-legend--rsi');
  const legend1h = createLegend(chart1h, 0, [[undefined], [undefined], [CHART_COLORS.ema50, CHART_COLORS.ema200]], 'chart-legend chart-legend--price-1h');
  const legendAdx = createLegend(chart1h, 1, [[CHART_COLORS.adx]], 'chart-legend chart-legend--adx');
  setCell(legend15, 0, 0, 'BTCUSDT 15m');
  setCell(legend1h, 0, 0, titles.title1h);

  /** Muestra en los rótulos los valores de la vela de 15m de `t` (o de la última si `t` es `null`). */
  function showBar15m(t: number | null): void {
    const i = t === null ? s15.candles.length - 1 : (index15.get(t) ?? -1);
    const candle = s15.candles[i];
    setCell(legend15, 1, 0, candle ? `A ${formatPrice(candle.open)}  M ${formatPrice(candle.high)}  m ${formatPrice(candle.low)}  C ${formatPrice(candle.close)}` : '');
    setCell(legend15, 2, 0, titled(titles.ema15m[0], valueOf(s15.emaFast[i]), formatPrice));
    setCell(legend15, 2, 1, titled(titles.ema15m[1], valueOf(s15.emaSlow[i]), formatPrice));
    setCell(legendRsi, 0, 0, titled(titles.rsi, valueOf(s15.rsi[i]), formatIndicator));
  }

  /** Igual para la vela de 1h. */
  function showBar1h(t: number | null): void {
    const i = t === null ? s1h.candles.length - 1 : (index1h.get(t) ?? -1);
    const candle = s1h.candles[i];
    setCell(legend1h, 1, 0, candle ? `A ${formatPrice(candle.open)}  M ${formatPrice(candle.high)}  m ${formatPrice(candle.low)}  C ${formatPrice(candle.close)}` : '');
    setCell(legend1h, 2, 0, titled(titles.ema1h[0], valueOf(s1h.emaFast[i]), formatPrice));
    setCell(legend1h, 2, 1, titled(titles.ema1h[1], valueOf(s1h.emaSlow[i]), formatPrice));
    setCell(legendAdx, 0, 0, titled(titles.adx, valueOf(s1h.adx[i]), formatIndicator));
  }

  // ---------- Carga y avance ----------

  function setAllData(): void {
    candles15.setData(s15.candles);
    emaFast15.setData(s15.emaFast);
    emaSlow15.setData(s15.emaSlow);
    rsi.setData(s15.rsi);
    candles1h.setData(s1h.candles);
    emaFast1h.setData(s1h.emaFast);
    emaSlow1h.setData(s1h.emaSlow);
    adx.setData(s1h.adx);
  }

  function rebuildIndexes(): void {
    index15.clear();
    index1h.clear();
    s15.candles.forEach((c, i) => index15.set(c.time, i));
    s1h.candles.forEach((c, i) => index1h.set(c.time, i));
  }

  function lastClosedMarker(): SeriesMarker<Time>[] {
    const last = s1h.candles[s1h.candles.length - 1];
    return last ? [{ time: last.time, position: 'aboveBar', shape: 'arrowDown', color: CHART_COLORS.text, text: 'Última cerrada' }] : [];
  }

  function startMarker(): SeriesMarker<Time>[] {
    return index15.has(startBarT)
      ? [{ time: startBarT as UTCTimestamp, position: 'belowBar', shape: 'arrowUp', color: CHART_COLORS.text, text: 'Inicio' }]
      : [];
  }

  function recenter(): void {
    chart15.timeScale().scrollToRealTime();
    chart1h.timeScale().scrollToRealTime();
  }

  /** El ancho inicial de las velas se fija en el primer `reset`; los siguientes (resincronizar) respetan el zoom del CEO. */
  let spacingApplied = false;

  function reset(view: SessionView): void {
    startBarT = view.startBarT;
    if (!spacingApplied) {
      spacingApplied = true;
      chart15.timeScale().applyOptions({ barSpacing: INITIAL_BAR_SPACING });
      chart1h.timeScale().applyOptions({ barSpacing: INITIAL_BAR_SPACING });
    }
    clockIndex.clear();
    clockIndex.add(view.candles['15m']);
    clockIndex.add(view.candles['1h']);
    s15 = toSeries15m(view.candles['15m']);
    s1h = toSeries1h(view.candles['1h']);
    rebuildIndexes();
    setAllData();
    markers15.setMarkers(startMarker());
    markers1h.setMarkers(lastClosedMarker());
    recenter();
    showBar15m(null);
    showBar1h(null);
    setFollowing(true);
  }

  function pushBar15m(bar: Bar15m): void {
    index15.set(bar.t, s15.candles.length);
    s15.candles.push(toCandle(bar));
    s15.emaFast.push(toPoint(bar.t, bar.indicators.emaFast));
    s15.emaSlow.push(toPoint(bar.t, bar.indicators.emaSlow));
    s15.rsi.push(toPoint(bar.t, bar.indicators.rsi));
  }

  function pushBar1h(bar: Bar1h): void {
    index1h.set(bar.t, s1h.candles.length);
    s1h.candles.push(toCandle(bar));
    s1h.emaFast.push(toPoint(bar.t, bar.indicators.emaFast));
    s1h.emaSlow.push(toPoint(bar.t, bar.indicators.emaSlow));
    s1h.adx.push(toPoint(bar.t, bar.indicators.adx));
  }

  function append(appended: SessionDelta['appended']): void {
    const bars15 = appended['15m'];
    const bars1h = appended['1h'];
    if (bars15.length === 0 && bars1h.length === 0) return;
    clockIndex.add(bars15);
    clockIndex.add(bars1h);
    const wasFollowing = following;
    for (const bar of bars15) pushBar15m(bar);
    for (const bar of bars1h) pushBar1h(bar);
    if (bars15.length > setDataThreshold) {
      // Lote grande: una sola carga de la serie completa en lugar de cientos de `update()`.
      setAllData();
      if (wasFollowing) recenter();
    } else {
      for (const bar of bars15) {
        candles15.update(toCandle(bar));
        emaFast15.update(toPoint(bar.t, bar.indicators.emaFast));
        emaSlow15.update(toPoint(bar.t, bar.indicators.emaSlow));
        rsi.update(toPoint(bar.t, bar.indicators.rsi));
      }
      for (const bar of bars1h) {
        candles1h.update(toCandle(bar));
        emaFast1h.update(toPoint(bar.t, bar.indicators.emaFast));
        emaSlow1h.update(toPoint(bar.t, bar.indicators.emaSlow));
        adx.update(toPoint(bar.t, bar.indicators.adx));
      }
    }
    if (bars1h.length > 0) markers1h.setMarkers(lastClosedMarker());
    if (!hovering) {
      showBar15m(null);
      showBar1h(null);
    }
  }

  // ---------- Seguir la última vela ----------

  let following = true;
  let hovering = false;
  const followListeners = new Set<(following: boolean) => void>();

  function setFollowing(value: boolean): void {
    if (value === following) return;
    following = value;
    for (const listener of followListeners) listener(value);
  }

  function isAtRightEdge(chart: IChartApi): boolean {
    return chart.timeScale().scrollPosition() >= RIGHT_OFFSET_BARS - FOLLOW_TOLERANCE_BARS;
  }
  const onRangeChange = (): void => setFollowing(isAtRightEdge(chart15) && isAtRightEdge(chart1h));
  chart15.timeScale().subscribeVisibleLogicalRangeChange(onRangeChange);
  chart1h.timeScale().subscribeVisibleLogicalRangeChange(onRangeChange);

  // ---------- Mira sincronizada ----------

  /** Mientras se pone la mira del otro gráfico, sus ecos se ignoran para que no rebote. */
  let syncing = false;

  const onMove15m = (param: MouseEventParams<Time>): void => {
    if (syncing) return;
    const t = param.time === undefined ? null : timeNumber(param.time);
    hovering = t !== null;
    showBar15m(t);
    syncing = true;
    try {
      const hourIndex = t === null ? undefined : index1h.get(hourOf(t));
      const bar = hourIndex === undefined ? undefined : s1h.candles[hourIndex];
      if (bar) {
        chart1h.setCrosshairPosition(bar.close, bar.time, candles1h);
        showBar1h(bar.time);
      } else {
        // La hora todavía no cerró (o no hay mira): sin mira en 1h.
        chart1h.clearCrosshairPosition();
        showBar1h(null);
      }
    } finally {
      syncing = false;
    }
  };

  const onMove1h = (param: MouseEventParams<Time>): void => {
    if (syncing) return;
    const t = param.time === undefined ? null : timeNumber(param.time);
    hovering = t !== null;
    showBar1h(t);
    syncing = true;
    try {
      // La vela de 1h lleva la mira a su primera vela de 15m.
      const barIndex = t === null ? undefined : index15.get(t);
      const bar = barIndex === undefined ? undefined : s15.candles[barIndex];
      if (bar) {
        chart15.setCrosshairPosition(bar.close, bar.time, candles15);
        showBar15m(bar.time);
      } else {
        chart15.clearCrosshairPosition();
        showBar15m(null);
      }
    } finally {
      syncing = false;
    }
  };
  chart15.subscribeCrosshairMove(onMove15m);
  chart1h.subscribeCrosshairMove(onMove1h);

  return {
    reset,
    append,
    recenter,
    onFollowChange(callback) {
      followListeners.add(callback);
      return () => {
        followListeners.delete(callback);
      };
    },
    destroy() {
      chart15.unsubscribeCrosshairMove(onMove15m);
      chart1h.unsubscribeCrosshairMove(onMove1h);
      chart15.timeScale().unsubscribeVisibleLogicalRangeChange(onRangeChange);
      chart1h.timeScale().unsubscribeVisibleLogicalRangeChange(onRangeChange);
      followListeners.clear();
      chart15.remove();
      chart1h.remove();
    },
  };
}
