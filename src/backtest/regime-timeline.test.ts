// Prueba la línea de régimen del backtest (TB-16): `segmentStarts` (inicio del tramo contiguo de cada vela) y `buildRegimeTimeline`
// (una lectura por vela de 4h, igual a la de `detectRegime` sobre las velas hasta ahí; un hueco reinicia el calentamiento).
import { describe, expect, it } from 'vitest';
import { defaultRegimeConfig } from '../config/regime.js';
import { INTERVAL_MS, type Candle } from '../exchange/types.js';
import { detectRegime, type RegimeBar } from '../regime/detector.js';
import { longMixedBars, uptrendBars } from '../../tests/fixtures/regime/series.js';
import { fastRegimeConfig } from '../../tests/helpers/backtest-scenarios.js';
import { buildRegimeTimeline, segmentStarts } from './regime-timeline.js';

const H4 = INTERVAL_MS['4h'];

function asCandle(bar: RegimeBar): Candle {
  return {
    symbol: 'TESTUSDT',
    interval: '4h',
    openTime: bar.openTime,
    closeTime: bar.openTime + H4 - 1,
    open: bar.close,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: 1,
    quoteVolume: 1,
    trades: 1,
  };
}

describe('segmentStarts', () => {
  it('sin huecos todas las velas empiezan en el índice 0', () => {
    const candles = [0, 1, 2, 3].map((i) => ({ openTime: i * H4 }));
    expect(segmentStarts(candles, H4)).toEqual([0, 0, 0, 0]);
  });

  it('cada hueco abre un tramo nuevo que empieza en la vela posterior al salto', () => {
    const candles = [0, 1, 3, 4, 7].map((i) => ({ openTime: i * H4 }));
    expect(segmentStarts(candles, H4)).toEqual([0, 0, 2, 2, 4]);
  });

  it('una vela repetida también corta el tramo', () => {
    const candles = [{ openTime: 0 }, { openTime: H4 }, { openTime: H4 }];
    expect(segmentStarts(candles, H4)).toEqual([0, 0, 2]);
  });

  it('una lista vacía da una lista vacía', () => {
    expect(segmentStarts([], H4)).toEqual([]);
  });
});

describe('buildRegimeTimeline', () => {
  it('una lista vacía da una línea vacía', () => {
    expect(buildRegimeTimeline([])).toEqual([]);
  });

  it('da una lectura por vela, alineada con las velas', () => {
    const candles = uptrendBars(120).map(asCandle);
    expect(buildRegimeTimeline(candles, fastRegimeConfig)).toHaveLength(120);
  });

  it('es equivalente a detectRegime sobre las velas hasta cada punto (serie de 650 velas, configuración por defecto)', () => {
    const bars = longMixedBars();
    const timeline = buildRegimeTimeline(bars.map(asCandle), defaultRegimeConfig);
    for (const i of [100, 499, 520, 560, 600, 649]) {
      const expected = detectRegime(bars.slice(0, i + 1), defaultRegimeConfig).at(-1);
      expect(timeline[i]).toEqual(expected);
    }
    // la muestra no es trivial: antes del calentamiento es dudoso y al final hay un régimen confirmado
    expect(timeline[100]?.confirmed).toBe('dudoso');
    expect(timeline.slice(520).some((r) => r.confirmed !== 'dudoso')).toBe(true);
  });

  it('un hueco reinicia el calentamiento: las velas siguientes vuelven a ser dudosas', () => {
    const all = uptrendBars(80).map(asCandle);
    const withGap = [...all.slice(0, 40), ...all.slice(41)]; // falta la vela 40
    const timeline = buildRegimeTimeline(withGap, fastRegimeConfig);
    expect(timeline).toHaveLength(79);
    // antes del hueco ya hay tendencia confirmada
    expect(timeline[39]?.confirmed).toBe('tendencia_alcista');
    // el tramo nuevo tiene 39 velas: calentamiento de 20, así que las primeras 19 lecturas crudas son dudosas
    for (let i = 40; i < 40 + 19; i += 1) {
      expect(timeline[i]?.raw).toBe('dudoso');
      expect(timeline[i]?.confirmed).toBe('dudoso');
    }
    // y cada tramo se calcula por separado, como si el otro no existiera
    expect(timeline.slice(40)).toEqual(detectRegime(withGap.slice(40), fastRegimeConfig));
    expect(timeline.slice(0, 40)).toEqual(detectRegime(withGap.slice(0, 40), fastRegimeConfig));
  });

  it('sin hueco el mismo punto ya tiene régimen confirmado (el reinicio no es por la serie)', () => {
    const timeline = buildRegimeTimeline(uptrendBars(80).map(asCandle), fastRegimeConfig);
    expect(timeline[45]?.confirmed).toBe('tendencia_alcista');
  });

  it('rechaza una vela incoherente (máximo menor que el mínimo)', () => {
    const candles = uptrendBars(30).map(asCandle);
    candles[10] = { ...(candles[10] as Candle), high: 1, low: 50 };
    expect(() => buildRegimeTimeline(candles, fastRegimeConfig)).toThrow(RangeError);
  });
});
