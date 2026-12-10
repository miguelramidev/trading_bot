// Prueba el filtro de tendencia diaria con series armadas a mano (canal de 3 días): rupturas al alza y a la baja, cierre igual al
// extremo (no rompe), sin ruptura, menos de N+1 días, hueco de un día y el borde de las 00:00 UTC. Con N=50 por defecto, un caso.
import { describe, expect, it } from 'vitest';
import { defaultTrendConfig, parseTrendConfig } from '../config/trend.js';
import { dailyTrendAt, dailyTrendSeries, lastClosedDailyIndex, type DailyBar } from './daily-trend.js';

const DAY = 86_400_000;
const D0 = Date.UTC(2024, 0, 1);
const config3 = parseTrendConfig({ donchianPeriod: 3, historyDays: 10 });

/** Vela diaria del día `n` desde D0: [high, low, close]. */
const bar = (n: number, high: number, low: number, close: number): DailyBar => ({ openTime: D0 + n * DAY, high, low, close });

/**
 * Serie de 10 días (N=3). Ventana = los 3 días anteriores, sin el actual.
 * d0-d2: sin datos suficientes. d3: ventana d0-d2 (máx 11, mín 9), cierre 10,5 -> sin ruptura.
 * d4: ventana d1-d3 (máx 11), cierre 11,5 -> alcista (con el día actual incluido, máx 12, no habría roto).
 * d5: cierre 11,9 dentro del canal -> sigue alcista. d6: ventana d3-d5 (mín 9), cierre 8,5 -> bajista.
 * d7: ventana d4-d6 (mín 8), cierre 8 igual al mínimo: no rompe estrictamente -> sigue bajista.
 * d8: ventana d5-d7 (máx 12), cierre 12 igual al máximo: no rompe -> sigue bajista. d9: ventana d6-d8 (máx 12), cierre 12,5 -> alcista.
 */
const series: DailyBar[] = [
  bar(0, 11, 9, 10),
  bar(1, 11, 9, 10),
  bar(2, 11, 9, 10),
  bar(3, 11, 9, 10.5),
  bar(4, 12, 10, 11.5),
  bar(5, 12, 11, 11.9),
  bar(6, 12, 8, 8.5),
  bar(7, 9, 7.5, 8),
  bar(8, 12, 8, 12),
  bar(9, 13, 12, 12.5),
];

describe('dailyTrendSeries', () => {
  it('da la lectura esperada en cada día: ruptura al alza, a la baja, mantiene y vuelve a romper', () => {
    expect(dailyTrendSeries(series, config3)).toEqual([
      'ninguna', 'ninguna', 'ninguna', 'ninguna', 'alcista', 'alcista', 'bajista', 'bajista', 'bajista', 'alcista',
    ]);
  });

  it('compara con los N días anteriores sin incluir el día actual', () => {
    // d4 cierra en 11,5: rompe el máximo de d1-d3 (11) aunque su propio high (12) sea mayor.
    expect(dailyTrendSeries(series.slice(0, 5), config3).at(-1)).toBe('alcista');
  });

  it('un cierre igual al máximo o al mínimo del canal no rompe', () => {
    const flat = [bar(0, 11, 9, 10), bar(1, 11, 9, 10), bar(2, 11, 9, 10)];
    expect(dailyTrendSeries([...flat, bar(3, 11, 9, 11)], config3).at(-1)).toBe('ninguna');
    expect(dailyTrendSeries([...flat, bar(3, 11, 9, 9)], config3).at(-1)).toBe('ninguna');
  });

  it('sin ruptura nunca da tendencia', () => {
    const flat = Array.from({ length: 10 }, (_, i) => bar(i, 11, 9, 10));
    expect(dailyTrendSeries(flat, config3)).toEqual(Array(10).fill('ninguna'));
  });

  it('con menos de N+1 días da ninguna aunque el último cierre sea enorme; con N+1 ya lee', () => {
    const three = [bar(0, 11, 9, 10), bar(1, 11, 9, 10), bar(2, 50, 9, 50)];
    expect(dailyTrendSeries(three, config3)).toEqual(['ninguna', 'ninguna', 'ninguna']);
    expect(dailyTrendSeries([...three.slice(0, 2), bar(2, 11, 9, 10), bar(3, 50, 9, 50)], config3).at(-1)).toBe('alcista');
    expect(dailyTrendSeries([], config3)).toEqual([]);
  });

  it('una ruptura a la baja desde ninguna da bajista', () => {
    const bars = [bar(0, 11, 9, 10), bar(1, 11, 9, 10), bar(2, 11, 9, 10), bar(3, 10, 7, 8)];
    expect(dailyTrendSeries(bars, config3).at(-1)).toBe('bajista');
  });

  it('un día faltante borra el estado y hay que juntar N+1 días seguidos otra vez', () => {
    const withoutD5 = series.filter((_, i) => i !== 5); // d4 alcista, salto, d6...
    // d6 empieza tramo nuevo (1), d7 (2), d8 (3), d9 (4): recién d9 puede leer; ventana d6-d8 (máx 12), cierre 12,5 -> alcista.
    expect(dailyTrendSeries(withoutD5, config3)).toEqual([
      'ninguna', 'ninguna', 'ninguna', 'ninguna', 'alcista', 'ninguna', 'ninguna', 'ninguna', 'alcista',
    ]);
  });

  it('con el período por defecto (50) hacen falta 51 días', () => {
    expect(defaultTrendConfig.donchianPeriod).toBe(50);
    const flat = Array.from({ length: 50 }, (_, i) => bar(i, 11, 9, 10));
    expect(dailyTrendSeries([...flat.slice(0, 49), bar(49, 20, 9, 20)]).at(-1)).toBe('ninguna'); // 50 velas: no alcanza
    expect(dailyTrendSeries([...flat, bar(50, 20, 9, 20)]).at(-1)).toBe('alcista'); // 51 velas
    expect(dailyTrendSeries([...flat, bar(50, 11, 5, 5)]).at(-1)).toBe('bajista');
  });

  it('no modifica la lista que recibe', () => {
    const frozen = Object.freeze(series.map((b) => Object.freeze({ ...b })));
    expect(() => dailyTrendSeries(frozen, config3)).not.toThrow();
  });
});

describe('entradas inválidas', () => {
  const ok = [bar(0, 11, 9, 10), bar(1, 11, 9, 10)];
  it('rechaza una vela diaria repetida o desordenada, nombrando el índice', () => {
    expect(() => dailyTrendSeries([...ok, bar(1, 11, 9, 10)], config3)).toThrow(/vela diaria 2: openTime repetido o desordenado/);
    expect(() => dailyTrendSeries([...ok, bar(0, 11, 9, 10)], config3)).toThrow(RangeError);
  });
  it('rechaza valores no finitos (NaN, Infinity)', () => {
    expect(() => dailyTrendSeries([...ok, bar(2, 11, 9, Number.NaN)], config3)).toThrow(/vela diaria 2: valores no finitos/);
    expect(() => dailyTrendSeries([bar(0, Number.POSITIVE_INFINITY, 9, 10)], config3)).toThrow(/no finitos/);
  });
  it('rechaza velas incoherentes (cierre fuera de low-high)', () => {
    expect(() => dailyTrendSeries([...ok, bar(2, 11, 9, 12)], config3)).toThrow(/low <= close <= high/);
  });
  it('rechaza high menor que low y cierre por debajo del low, nombrando el índice', () => {
    expect(() => dailyTrendSeries([...ok, bar(2, 8, 9, 8.5)], config3)).toThrow(/vela diaria 2: se exige low <= close <= high/);
    expect(() => dailyTrendSeries([...ok, bar(2, 11, 9, 8)], config3)).toThrow(/vela diaria 2: se exige/);
  });
  it('rechaza -Infinity, openTime no finito y low no finito', () => {
    expect(() => dailyTrendSeries([bar(0, 11, Number.NEGATIVE_INFINITY, 10)], config3)).toThrow(/vela diaria 0: valores no finitos/);
    expect(() => dailyTrendSeries([{ openTime: Number.NaN, high: 11, low: 9, close: 10 }], config3)).toThrow(RangeError);
  });
  it('acepta cierre igual a low o a high y velas de una sola punta (low = high)', () => {
    expect(() => dailyTrendSeries([bar(0, 11, 9, 9), bar(1, 11, 9, 11), bar(2, 10, 10, 10)], config3)).not.toThrow();
  });
  it('un día faltante en la serie NO tira error (solo reinicia el estado)', () => {
    const gap = [bar(0, 11, 9, 10), bar(2, 11, 9, 10), bar(5, 11, 9, 10)];
    expect(dailyTrendSeries(gap, config3)).toEqual(['ninguna', 'ninguna', 'ninguna']);
    expect(dailyTrendAt(gap, D0 + 10 * DAY, config3)).toBe('ninguna');
  });
  it('dailyTrendAt también las rechaza si caen entre los días cerrados', () => {
    expect(() => dailyTrendAt([...ok, bar(2, 11, 9, Number.NaN)], D0 + 10 * DAY, config3)).toThrow(RangeError);
  });
});

describe('lastClosedDailyIndex', () => {
  it('una vela está cerrada desde las 00:00 UTC del día siguiente, ni un ms antes', () => {
    expect(lastClosedDailyIndex(series, D0 + DAY - 1)).toBe(-1);
    expect(lastClosedDailyIndex(series, D0 + DAY)).toBe(0);
    expect(lastClosedDailyIndex(series, D0 + 5 * DAY - 1)).toBe(3);
    expect(lastClosedDailyIndex(series, D0 + 5 * DAY)).toBe(4);
    expect(lastClosedDailyIndex(series, D0 + 100 * DAY)).toBe(9);
  });
});

describe('dailyTrendAt', () => {
  it('en las 00:00 UTC exactas cuenta el día que acaba de cerrar; un ms antes, no', () => {
    expect(dailyTrendAt(series, D0 + 5 * DAY - 1, config3)).toBe('ninguna'); // último cerrado: d3
    expect(dailyTrendAt(series, D0 + 5 * DAY, config3)).toBe('alcista'); // d4 cerró justo ahora
    expect(dailyTrendAt(series, D0 + 7 * DAY - 1, config3)).toBe('alcista'); // d5
    expect(dailyTrendAt(series, D0 + 7 * DAY, config3)).toBe('bajista'); // d6
  });

  it('el día en curso nunca entra, aunque la lista lo traiga (con cierre parcial que rompería)', () => {
    const withToday = [...series.slice(0, 4), bar(4, 12, 10, 11.5)];
    expect(dailyTrendAt(withToday, D0 + 4 * DAY + 12 * 3_600_000, config3)).toBe('ninguna'); // a las 12:00 de d4, d4 no cerró
  });

  it('no mira el futuro: agregar días posteriores al instante no cambia la lectura', () => {
    for (let n = 0; n <= 10; n += 1) {
      const instant = D0 + n * DAY;
      const closedOnly = series.filter((b) => b.openTime + DAY <= instant);
      expect(dailyTrendAt(series, instant, config3)).toBe(dailyTrendSeries(closedOnly, config3).at(-1) ?? 'ninguna');
    }
  });

  it('antes de que cierre el primer día, y con lista vacía, da ninguna', () => {
    expect(dailyTrendAt(series, D0, config3)).toBe('ninguna');
    expect(dailyTrendAt([], D0 + 5 * DAY, config3)).toBe('ninguna');
  });
});
