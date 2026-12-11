// Prueba el desglose por año de los descartes que no son señales (TB-44, corrección I1): el grid de 1h registra cada apertura que no se concreta
// (`entryDiscardEvents`: open_out_of_range, entries_dropped) y cada hueco con el grid abierto (`openTradeGapEvents`) con su instante, y
// `discardsOf` / `gridHourlyRunReport` los cuentan en el año UTC de ese instante sin duplicar el total (que sale de las notas). La señal de
// la decisión sigue `taken`. Sin eventos (la tendencia), `discardsOf` queda igual que antes: lo extra solo cuenta en el total.
import { describe, expect, it } from 'vitest';
import { defaultValidationConfig } from '../config/validation.js';
import type { SignalEvent } from '../metrics/index.js';
import {
  GRID_T,
  HOUR_MS,
  M5_MS,
  aggregate,
  anyAdxHourly,
  continued,
  fundingAt,
  gridHead,
  gridScenarioData,
  gridSpec,
  handCandles5m,
} from '../../tests/helpers/intraday-scenarios.js';
import { gridHourlyRunReport, type GridHourlyReportConfig } from './grid-hourly-report.js';
import { runGridHourlyBacktest, type GridHourlyRunResult } from './intraday-grid-hourly.js';
import { discardsOf, type DiscardGroupSpec } from './intraday-report.js';

type Bar4 = readonly [number, number, number, number];

const T = GRID_T;
const flat = (price: number, count: number): Bar4[] => Array.from({ length: count }, () => [price, price, price, price] as const);
const decisionRate = fundingAt(T - 3 * HOUR_MS, 0.0001, 100);
const config: GridHourlyReportConfig = {
  validation: defaultValidationConfig,
  minTradesForSignificance: 2,
  minTradesForApproval: 100,
  maxDrawdownForApproval: 0.3,
  minProfitFactor: 1.3,
  optimizationFraction: 0.7,
};

function run(bars: readonly Bar4[]): GridHourlyRunResult {
  const head = gridHead();
  const data = gridScenarioData(continued(head, handCandles5m(T, bars)), { funding: [decisionRate] });
  return runGridHourlyBacktest(data, gridSpec(data, { hourly: anyAdxHourly }));
}

const taken = (t: number): SignalEvent => ({ t, strategy: 'grid1h', symbol: 'BTCUSDT', outcome: 'taken' });
const rejected = (t: number, code: string): SignalEvent => ({ t, strategy: 'grid1h', symbol: 'BTCUSDT', outcome: 'strategy_rejected', code });

describe('el grid de 1h registra cada apertura que no se concreta, con su instante y su año', () => {
  it('una apertura de 5m fuera del rango deja open_out_of_range en el instante de la decisión, y la señal sigue taken', () => {
    const result = run([[102.5, 102.5, 102.5, 102.5], ...flat(102.5, 3)]);
    expect(result.entryDiscardEvents).toEqual([{ t: T, code: 'open_out_of_range' }]);
    expect(result.dataNotes.openOutOfRange).toBe(1);
    expect(result.signals).toEqual([taken(T)]);
    expect(result.trades).toEqual([]);
  });

  it('una decisión sin vela de 5m donde abrir deja entries_dropped con t = el final del período', () => {
    const data = gridScenarioData(gridHead(), { funding: [decisionRate] });
    const result = runGridHourlyBacktest(data, gridSpec(data, { to: T }));
    expect(result.entryDiscardEvents).toEqual([{ t: T, code: 'entries_dropped' }]);
    expect(result.dataNotes.entriesDropped).toBe(1);
    expect(result.signals).toEqual([taken(T)]);
  });

  it('una decisión cuya vela de 5m falta deja entries_dropped en el instante de la vela que faltó', () => {
    const full = continued(gridHead(), handCandles5m(T, flat(101, 14)));
    const data = gridScenarioData(full.filter((c) => c.openTime !== T), { funding: [decisionRate] });
    const result = runGridHourlyBacktest(data, gridSpec(data));
    expect(result.entryDiscardEvents).toEqual([{ t: T, code: 'entries_dropped' }]);
    expect(result.dataNotes.entriesDropped).toBe(1);
  });

  it('un hueco de 5m con el grid abierto deja open_trade_gaps_5m en el instante de la vela que faltó', () => {
    const full = continued(gridHead(), handCandles5m(T, [[101, 101, 101, 101], [101, 101, 100.4, 100.4], [100.4, 101.1, 100.4, 101.1], ...flat(101.1, 3)]));
    const missing = T + M5_MS;
    const gapRaw = { candles15m: aggregate(full, '15m'), candles1h: aggregate(full, '1h') };
    const data = gridScenarioData(full.filter((c) => c.openTime !== missing), { funding: [decisionRate], raw: gapRaw });
    const result = runGridHourlyBacktest(data, gridSpec(data));
    expect(result.openTradeGapEvents).toEqual([{ t: missing, code: 'open_trade_gaps_5m' }]);
    expect(result.dataNotes.openTradeGaps5m).toBe(1);
    expect(result.entryDiscardEvents).toEqual([]);
  });

  it('una corrida limpia no deja eventos', () => {
    const result = run([[101, 101, 100.4, 100.4], ...flat(100.4, 5)]);
    expect(result.trades).toHaveLength(1);
    expect(result.entryDiscardEvents).toEqual([]);
    expect(result.openTradeGapEvents).toEqual([]);
  });

  it('el informe cuenta la apertura fuera del rango en el año del evento y el total sale de la nota, sin duplicarse', () => {
    const result = run([[102.5, 102.5, 102.5, 102.5], ...flat(102.5, 3)]);
    const report = gridHourlyRunReport(result, 1000, config);
    // Los escenarios están en enero de 2024 (UTC).
    expect(report.discards.total).toEqual({ open_out_of_range: 1 });
    expect(report.discards.byYear['2024']).toEqual({ open_out_of_range: 1 });
    expect(report.discards.groups.find((g) => g.label === 'Apertura fuera del rango')?.count).toBe(1);
    expect(report.discards.total['taken']).toBeUndefined();
  });
});

describe('gridHourlyRunReport: los eventos se reparten por año y el total no se duplica', () => {
  const dec31 = Date.UTC(2023, 11, 31, 23, 55);
  const jan1 = Date.UTC(2024, 0, 1, 0, 0);
  const base = run([[102.5, 102.5, 102.5, 102.5], ...flat(102.5, 3)]);

  it('un evento el 31 de diciembre y otro el 1 de enero van a años distintos, y el total es el de las notas', () => {
    const synthetic: GridHourlyRunResult = {
      ...base,
      signals: [],
      dataNotes: { ...base.dataNotes, openOutOfRange: 2, entriesDropped: 1, openTradeGaps5m: 1, openTradeGaps15m: 0 },
      entryDiscardEvents: [
        { t: dec31, code: 'open_out_of_range' },
        { t: jan1, code: 'open_out_of_range' },
        { t: jan1, code: 'entries_dropped' },
      ],
      openTradeGapEvents: [{ t: dec31, code: 'open_trade_gaps_5m' }],
    };
    const { discards } = gridHourlyRunReport(synthetic, 1000, config);
    expect(discards.total).toEqual({ open_out_of_range: 2, entries_dropped: 1, open_trade_gaps_5m: 1 });
    expect(discards.byYear['2023']).toEqual({ open_out_of_range: 1, open_trade_gaps_5m: 1 });
    expect(discards.byYear['2024']).toEqual({ open_out_of_range: 1, entries_dropped: 1 });
    // Sumar los años da el total: nada se cuenta dos veces.
    for (const [code, n] of Object.entries(discards.total)) {
      expect((discards.byYear['2023']?.[code] ?? 0) + (discards.byYear['2024']?.[code] ?? 0)).toBe(n);
    }
    expect(discards.groups.find((g) => g.label === 'Huecos')?.count).toBe(2);
  });

  it('la señal de la decisión sigue contando como taken: no aparece en los descartes', () => {
    const { discards } = gridHourlyRunReport(base, 1000, config);
    expect(base.signals).toEqual([taken(T)]);
    expect(Object.keys(discards.total)).toEqual(['open_out_of_range']);
  });
});

describe('discardsOf', () => {
  const groups: readonly DiscardGroupSpec[] = [{ label: 'Apertura', codes: ['open_out_of_range'] }];
  const y23 = Date.UTC(2023, 5, 1);
  const y24 = Date.UTC(2024, 5, 1);

  it('reparte los eventos por año UTC de su instante, junto con las señales rechazadas', () => {
    const report = discardsOf(
      [rejected(y23, 'grid1h:range_too_narrow'), taken(y24)],
      { open_out_of_range: 3 },
      groups,
      [
        { t: y23, code: 'open_out_of_range' },
        { t: y24, code: 'open_out_of_range' },
        { t: y24 + 1000, code: 'open_out_of_range' },
      ],
    );
    expect(report.byYear['2023']).toEqual({ 'grid1h:range_too_narrow': 1, open_out_of_range: 1 });
    expect(report.byYear['2024']).toEqual({ open_out_of_range: 2 });
    expect(report.total).toEqual({ 'grid1h:range_too_narrow': 1, open_out_of_range: 3 });
  });

  it('un evento en un año sin señales crea ese año', () => {
    const report = discardsOf([], { open_out_of_range: 1 }, groups, [{ t: y24, code: 'open_out_of_range' }]);
    expect(Object.keys(report.byYear)).toEqual(['2024']);
  });

  it('el total sale de las notas aunque los eventos sean más o menos: no se suman los dos', () => {
    const report = discardsOf([], { open_out_of_range: 5 }, groups, [{ t: y24, code: 'open_out_of_range' }]);
    expect(report.total).toEqual({ open_out_of_range: 5 });
  });

  it('sin eventos (la tendencia) lo extra solo cuenta en el total y el desglose por año queda como antes', () => {
    const signals = [rejected(y23, 'trend:max_leverage'), rejected(y24, 'trend:max_leverage'), taken(y24)];
    const report = discardsOf(signals, { entries_dropped: 2, entry_cancelled_gap: 0 }, [{ label: 'Huecos', codes: ['entries_dropped'] }]);
    expect(report.total).toEqual({ 'trend:max_leverage': 2, entries_dropped: 2 });
    expect(report.byYear).toEqual({ '2023': { 'trend:max_leverage': 1 }, '2024': { 'trend:max_leverage': 1 } });
    expect(report.groups).toEqual([
      { label: 'Huecos', codes: ['entries_dropped'], count: 2 },
      { label: 'trend:max_leverage', codes: ['trend:max_leverage'], count: 2 },
    ]);
    // Con una lista de eventos vacía da lo mismo.
    expect(discardsOf(signals, { entries_dropped: 2, entry_cancelled_gap: 0 }, [{ label: 'Huecos', codes: ['entries_dropped'] }], [])).toEqual(report);
  });

  it('las notas en 0 no agregan códigos al total', () => {
    expect(discardsOf([], { open_out_of_range: 0 }, groups).total).toEqual({});
  });
});
