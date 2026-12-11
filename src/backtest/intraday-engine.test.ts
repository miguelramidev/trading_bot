// Prueba el motor intradía de la tendencia de 1h (TB-43, parte 6) con escenarios sintéticos de velas de 5m (tests/helpers/intraday-scenarios.ts):
// decisión en el cierre de 15m y ejecución en la apertura de 5m siguiente, capital compuesto, funding a 5m, límite diario, descartes por
// motivo, paridad campo por campo con `direct-sim`, y sin mirar el futuro (la vela de 1h en curso no cuenta y recortar los datos posteriores
// a un instante no cambia las decisiones hasta él).
import { describe, expect, it } from 'vitest';
import type { Candle } from '../exchange/types.js';
import {
  M15_MS,
  M5_MS,
  SYMBOL,
  candles5mFromLegs,
  cutData,
  fastTrend,
  fundingAt,
  mixedLegs,
  occupiedLegs,
  rawScenario,
  scenarioData,
  trendSpec,
} from '../../tests/helpers/intraday-scenarios.js';
import { marketFillPrice } from './costs.js';
import { applyDirectFunding, openDirect, stepDirect } from './direct-sim.js';
import { assembleIntradayData, type IntradayData } from './intraday-data.js';
import { runTrendBacktest, type TrendRunResult } from './intraday-engine.js';
import type { DirectOrder, DirectPosition } from './types.js';

const HOUR = 3_600_000;
const mixed = scenarioData(candles5mFromLegs(mixedLegs));
const spec = trendSpec(mixed);
const full = runTrendBacktest(mixed, spec);

/** Hora UTC del 5 de enero de 2024 (o del día siguiente con horas de 24 en adelante). */
const jan5 = (hour: number, minute = 0): number => Date.UTC(2024, 0, 5, hour, minute);

function trade(result: TrendRunResult, index: number): TrendRunResult['trades'][number] {
  const found = result.trades[index];
  if (found === undefined) throw new Error(`el escenario no tiene la operación ${index}`);
  return found;
}

/** Los mismos datos con las velas de 5m cambiadas (las demás series quedan como estaban). */
function withCandles5m(data: IntradayData, candles5m: readonly Candle[]): IntradayData {
  return assembleIntradayData(SYMBOL, { ...rawScenario(candles5mFromLegs(mixedLegs)), candles5m });
}

describe('runTrendBacktest: una corrida completa', () => {
  it('toma las tres operaciones del escenario: ganadora, perdedora y ganadora', () => {
    expect(full.trades.map((t) => [t.side, t.direction, t.exitReason])).toEqual([
      ['long', 'alcista', 'take_profit'],
      ['long', 'alcista', 'stop'],
      ['long', 'alcista', 'take_profit'],
    ]);
    expect(full.signals.filter((s) => s.outcome === 'taken')).toHaveLength(3);
    expect(full.noSetups.no_rsi_cross).toBeGreaterThan(0);
    expect(full.dataNotes).toEqual({ entriesDropped: 0, entryCancelledGap: 0, openTradeGaps5m: 0, fundingMarkFallbacks: 0, fundingMarkFromLastCandle: 0, fundingSkippedNoPrice: 0 });
    expect(full.gapSkips).toEqual({ '15m': 0, '1h': 0, '1h_stale': 0 });
  });

  it('decide en el cierre de 15m y entra en la apertura de la vela de 5m siguiente, con deslizamiento y comisión taker', () => {
    for (const t of full.trades) {
      expect(t.decidedAt % M15_MS).toBe(0);
      expect(t.openedAt).toBe(t.decidedAt);
      const candle = mixed.candles5m.find((c) => c.openTime === t.openedAt);
      expect(t.entryPrice).toBeCloseTo(marketFillPrice('buy', candle?.open ?? NaN, spec.costs.slippageRate), 10);
      expect(t.signalClose).toBe(mixed.candles15m.find((c) => c.openTime + M15_MS === t.decidedAt)?.close);
      expect(t.closedAt % M5_MS).toBe(0);
    }
  });

  it('el objetivo sale taker con deslizamiento: la ganadora no llega a 2R netos', () => {
    const win = trade(full, 0);
    expect(win.exitPrice).toBeCloseTo(marketFillPrice('sell', win.takeProfitPrice, spec.costs.slippageRate), 10);
    expect(win.rMultiple).toBeGreaterThan(1);
    expect(win.rMultiple).toBeLessThan(2);
  });

  it('el capital es compuesto: cada operación se dimensiona con el capital realizado', () => {
    expect(trade(full, 0).capitalAtOpen).toBe(100);
    expect(trade(full, 1).capitalAtOpen).toBeCloseTo(trade(full, 0).capitalAfterUsdt, 12);
    expect(trade(full, 2).capitalAtOpen).toBeCloseTo(trade(full, 1).capitalAfterUsdt, 12);
    expect(full.finalCapital).toBeCloseTo(trade(full, 2).capitalAfterUsdt, 12);
    expect(full.finalCapital).toBeCloseTo(100 + full.trades.reduce((sum, t) => sum + t.netPnlUsdt, 0), 9);
    for (const t of full.trades) {
      expect(t.riskUsdt).toBeLessThanOrEqual(t.capitalAtOpen * 0.01 + 1e-9);
      expect(t.riskUsdt).toBeGreaterThan(t.capitalAtOpen * 0.0098);
    }
    expect(full.stageDrawdownWouldPauseAt).toBeNull();
  });

  it('un punto de patrimonio por cierre de 15m del período; sin nada abierto vale el capital realizado', () => {
    const lastClose = Math.floor(spec.period.to / M15_MS) * M15_MS;
    expect(full.equity).toHaveLength((lastClose - spec.period.from) / M15_MS);
    expect(full.equity[0]?.t).toBe(spec.period.from + M15_MS);
    expect(full.equity.at(-1)).toEqual({ t: lastClose, equityUsdt: full.finalCapital });
    const first = trade(full, 0);
    const during = full.equity.find((p) => p.t === first.openedAt + 6 * M5_MS);
    expect(during?.equityUsdt).not.toBe(100);
  });

  it('el contexto de la operación sale del plan: hora de Asunción, franja y variante A', () => {
    const first = trade(full, 0).context;
    expect(first.asuncion).toMatchObject({ date: '2024-01-05', time: '05:00', weekday: 'viernes' });
    expect(first.inSchedule).toBe(false);
    expect(trade(full, 1).context.inSchedule).toBe(true); // 18:15 UTC = 15:15 en Asunción
    expect(first.dailyTrend).toBe('sin_datos'); // el escenario no tiene 51 días
    expect(first.atr15mPercentile).not.toBeNull(); // más de un día de velas de 15m antes de la señal
    expect(first.barsToExit15m).toBe(Math.ceil((trade(full, 0).closedAt - trade(full, 0).openedAt) / M15_MS));
    expect(first.atrStopPrice).toBe(trade(full, 0).stopPrice); // en la variante A el stop es el de ATR
  });
});

describe('runTrendBacktest: variante B (stop en el swing)', () => {
  it('usa el último pivote como stop y el contexto trae el stop y el objetivo de la variante A', () => {
    const result = runTrendBacktest(mixed, trendSpec(mixed, { trend: fastTrend('swing') }));
    expect(result.trades.length).toBeGreaterThan(0);
    const first = trade(result, 0);
    expect(first.context.swingIndexAgo).not.toBeNull();
    expect(first.stopPrice).toBeLessThan(first.signalClose);
    expect(first.context.atrStopPrice).not.toBe(first.stopPrice);
  });
});

describe('runTrendBacktest: lugar ocupado y límite diario', () => {
  it('una señal con la operación abierta se cuenta como risk:max_open_bots', () => {
    const data = scenarioData(candles5mFromLegs(occupiedLegs));
    const result = runTrendBacktest(data, trendSpec(data));
    expect(result.trades).toHaveLength(1);
    expect(result.signals.filter((s) => s.code === 'risk:max_open_bots')).toHaveLength(1);
    const rejected = result.signals.find((s) => s.code === 'risk:max_open_bots');
    expect(rejected?.t).toBeGreaterThan(trade(result, 0).openedAt);
    expect(rejected?.t).toBeLessThan(trade(result, 0).closedAt);
  });

  it('con una pérdida seguida de la perdedora, la señal del mismo día se rechaza (risk:daily_losses) y el día siguiente vuelve a abrir', () => {
    const blocked = runTrendBacktest(mixed, trendSpec(mixed, { risk: { maxConsecutiveLossesPerDay: 1 } }));
    expect(blocked.trades.map((t) => t.exitReason)).toEqual(['take_profit', 'stop']);
    expect(blocked.signals.filter((s) => s.code === 'risk:daily_losses')).toHaveLength(1);
    expect(blocked.signals.find((s) => s.code === 'risk:daily_losses')?.t).toBe(jan5(23));
  });

  it('el límite diario en %: la pérdida del día de 1,1% del capital bloquea la señal siguiente (apagada, entra)', () => {
    // Desde las 12:00 la primera ganadora queda afuera del período: el día empieza con 100 y la perdedora resta 1,13.
    const from = jan5(12);
    const limited = runTrendBacktest(mixed, trendSpec(mixed, { risk: { maxDailyLossPct: 0.01 }, from }));
    expect(limited.trades.map((t) => t.exitReason)).toEqual(['stop']);
    expect(limited.signals.find((s) => s.code === 'risk:daily_losses')?.t).toBe(jan5(23));
    const off = runTrendBacktest(mixed, trendSpec(mixed, { risk: { maxDailyLossPct: undefined }, from }));
    expect(off.trades.map((t) => t.exitReason)).toEqual(['stop', 'take_profit']);
    // Con la ganadora del mismo día la suma del día es positiva y no bloquea.
    const withWin = runTrendBacktest(mixed, trendSpec(mixed, { risk: { maxDailyLossPct: 0.01 } }));
    expect(withWin.trades).toHaveLength(3);
  });
});

describe('runTrendBacktest: funding a 5m', () => {
  const first = trade(full, 0); // entra 08:00 UTC del 5, sale 10:10
  const quantity = first.quantity;
  const funding = (rows: ReturnType<typeof fundingAt>[]): TrendRunResult =>
    runTrendBacktest(scenarioData(candles5mFromLegs(mixedLegs), rows), spec);

  it('la fila de la apertura no la paga una posición llena justo ahí; una fila dentro de la operación sí (el largo paga con tasa positiva)', () => {
    const result = funding([fundingAt(jan5(8)), fundingAt(jan5(8) + 3, 0.0001), fundingAt(jan5(9), 0.0002)]);
    expect(trade(result, 0).fundingUsdt).toBeCloseTo(-quantity * 100 * 0.0002, 12);
    expect(trade(result, 0).netPnlUsdt - first.netPnlUsdt).toBeCloseTo(trade(result, 0).fundingUsdt, 10);
  });

  it('una fila a la hora del cierre no se paga (ya no está abierta); una dentro de la última vela de 5m sí', () => {
    const closedAt = first.closedAt;
    const atClose = funding([fundingAt(closedAt)]);
    expect(trade(atClose, 0).fundingUsdt).toBe(0);
    const inLastCandle = funding([fundingAt(closedAt - M5_MS)]);
    expect(trade(inLastCandle, 0).fundingUsdt).toBeCloseTo(-quantity * 100 * 0.0001, 12);
  });

  it('una fila sin precio de marca usa la apertura de la vela de 5m de esa franja y se cuenta', () => {
    const result = funding([fundingAt(jan5(9), 0.0001, null)]);
    const open9 = mixed.candles5m.find((c) => c.openTime === jan5(9))?.open ?? NaN;
    expect(trade(result, 0).fundingUsdt).toBeCloseTo(-quantity * open9 * 0.0001, 12);
    expect(result.dataNotes.fundingMarkFallbacks).toBe(1);
  });

  it('una operación que cruza las 00:00 UTC paga la fila de las 00:00', () => {
    const result = funding([fundingAt(Date.UTC(2024, 0, 6, 0, 0))]);
    expect(trade(result, 2).fundingUsdt).toBeLessThan(0);
    expect(trade(result, 0).fundingUsdt).toBe(0);
  });
});

describe('runTrendBacktest: descartes por motivo', () => {
  const rawMixed = rawScenario(candles5mFromLegs(mixedLegs));

  it('sin la vela de 5m de la apertura, la entrada se descarta y se cuenta', () => {
    const openedAt = trade(full, 0).openedAt;
    const data = withCandles5m(mixed, mixed.candles5m.filter((c) => c.openTime !== openedAt));
    const result = runTrendBacktest(data, trendSpec(data));
    expect(result.dataNotes.entriesDropped).toBe(1);
    expect(result.trades.map((t) => t.openedAt)).not.toContain(openedAt);
    expect(result.trades).toHaveLength(2);
  });

  it('si la vela abre en el stop o más allá, la entrada se cancela y se cuenta', () => {
    const { openedAt, stopPrice } = trade(full, 0);
    const gapped = mixed.candles5m.map((c) =>
      c.openTime === openedAt ? { ...c, open: stopPrice - 0.5, high: stopPrice - 0.2, low: stopPrice - 1, close: stopPrice - 0.5 } : c,
    );
    const data = withCandles5m(mixed, gapped);
    const result = runTrendBacktest(data, trendSpec(data));
    expect(result.dataNotes.entryCancelledGap).toBe(1);
    expect(result.trades).toHaveLength(2);
  });

  it('sin una vela de 5m con la posición abierta no se avanza ese paso y se cuenta', () => {
    const missing = trade(full, 0).openedAt + 6 * M5_MS;
    const data = withCandles5m(mixed, mixed.candles5m.filter((c) => c.openTime !== missing));
    const result = runTrendBacktest(data, trendSpec(data));
    expect(result.dataNotes.openTradeGaps5m).toBe(1);
    expect(result.trades).toHaveLength(3);
  });

  it('un hueco en la ventana de 15m salta las decisiones (skipped_gap) mientras dure la ventana', () => {
    const hole = jan5(9, 15);
    const data = assembleIntradayData(SYMBOL, { ...rawMixed, candles15m: rawMixed.candles15m.filter((c) => c.openTime !== hole) });
    const result = runTrendBacktest(data, trendSpec(data));
    expect(result.gapSkips['15m']).toBeGreaterThan(50); // la ventana de 140 velas de 15m cruza el hueco hasta salir de ella (o terminar los datos)
    expect(result.signals.filter((s) => s.outcome === 'skipped_gap')).toHaveLength(result.gapSkips['15m']);
    expect(result.gapSkips['1h'] + result.gapSkips['1h_stale']).toBe(0);
    expect(result.trades.map((t) => t.openedAt)).not.toContain(jan5(18, 15)); // dentro de la ventana saltada
  });

  it('un hueco de 1h: la ventana de 1h lo cruza y, la hora del hueco, la última vela cerrada no es la de esa hora', () => {
    const hole = jan5(9);
    const data = assembleIntradayData(SYMBOL, { ...rawMixed, candles1h: rawMixed.candles1h.filter((c) => c.openTime !== hole) });
    const result = runTrendBacktest(data, trendSpec(data));
    expect(result.gapSkips['1h_stale']).toBeGreaterThan(0);
    expect(result.gapSkips['1h']).toBeGreaterThan(0);
    expect(result.signals.filter((s) => s.outcome === 'skipped_gap').length).toBe(result.gapSkips['1h'] + result.gapSkips['1h_stale'] + result.gapSkips['15m']);
  });

  it('al terminar el período lo abierto se cierra al cierre de la última vela de 5m (end_of_data)', () => {
    const at = trade(full, 0).openedAt + 6 * M5_MS;
    const cut = cutData(mixed, at);
    const result = runTrendBacktest(cut, { ...spec, period: { ...spec.period, to: cut.to } });
    expect(result.trades).toHaveLength(1);
    expect(trade(result, 0)).toMatchObject({ exitReason: 'end_of_data', closedAt: at });
  });
});

describe('runTrendBacktest: paridad con direct-sim', () => {
  it('cada operación es idéntica a llamar a mano a openDirect, applyDirectFunding y stepDirect', () => {
    const rows = [fundingAt(jan5(9), 0.0001, 100), fundingAt(jan5(20), -0.0002, 100), fundingAt(Date.UTC(2024, 0, 6, 0, 0), 0.0003, 100)];
    const data = scenarioData(candles5mFromLegs(mixedLegs), rows);
    const result = runTrendBacktest(data, spec);
    expect(result.trades).toHaveLength(3);
    for (const t of result.trades) {
      const order: DirectOrder = {
        signal: { symbol: SYMBOL, side: t.side, entry: { type: 'market' }, stopPrice: t.stopPrice, takeProfitPrice: t.takeProfitPrice, takeProfitOrder: 'market' },
        filters: data.filters,
        quantity: t.quantity,
        riskUsdt: t.riskUsdt,
        marginUsdt: t.notional / t.leverage,
        liquidationPrice: 0, // el escenario no llega a la liquidación
        validUntil: t.decidedAt,
      };
      const candles = data.candles5m.filter((c) => c.openTime >= t.openedAt);
      const [firstCandle] = candles;
      const opened = firstCandle === undefined ? undefined : openDirect(order, firstCandle, spec.costs);
      if (opened?.status !== 'open') throw new Error('la entrada a mercado tiene que abrir');
      let position: DirectPosition = opened.position;
      let expected: ReturnType<typeof stepDirect> | undefined;
      for (const candle of candles) {
        for (const row of rows) {
          if (row.fundingTime >= candle.openTime && row.fundingTime < candle.openTime + M5_MS && candle.openTime > position.openedAt) {
            position = applyDirectFunding(position, { rate: row.fundingRate, markPrice: row.markPrice ?? NaN });
          }
        }
        expected = stepDirect(position, candle, spec.costs);
        if ('closed' in expected) break;
        position = expected.position;
      }
      if (expected === undefined || !('closed' in expected)) throw new Error('la operación tiene que cerrar');
      const { closed } = expected;
      expect({
        openedAt: t.openedAt,
        closedAt: t.closedAt,
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice,
        exitReason: t.exitReason,
        grossPnlUsdt: t.grossPnlUsdt,
        feesUsdt: t.feesUsdt,
        fundingUsdt: t.fundingUsdt,
        netPnlUsdt: t.netPnlUsdt,
        rMultiple: t.rMultiple,
      }).toEqual({
        openedAt: closed.openedAt,
        closedAt: closed.closedAt,
        entryPrice: position.entryPrice,
        exitPrice: closed.exitPrice,
        exitReason: closed.exitReason,
        grossPnlUsdt: closed.grossPnlUsdt,
        feesUsdt: closed.feesUsdt,
        fundingUsdt: closed.fundingUsdt,
        netPnlUsdt: closed.netPnlUsdt,
        rMultiple: closed.rMultiple,
      });
    }
    expect(result.trades.some((t) => t.fundingUsdt !== 0)).toBe(true);
  });
});

describe('runTrendBacktest: sin mirar el futuro', () => {
  const upTo = <T extends { t: number }>(items: readonly T[], at: number): T[] => items.filter((item) => item.t <= at);

  it('la vela de 1h en curso y las de 15m posteriores a T no cuentan: cambiarlas no cambia las decisiones hasta T', () => {
    const second = full.signals.filter((s) => s.outcome === 'taken')[1];
    if (second === undefined) throw new Error('el escenario tiene que tener una segunda señal');
    const at = second.t; // 18:15: la vela de 1h de las 18:00 todavía está en curso
    const garbage = (c: Candle): Candle => ({ ...c, open: 1, high: 1, low: 1, close: 1 });
    const data = assembleIntradayData(SYMBOL, {
      ...rawScenario(candles5mFromLegs(mixedLegs)),
      candles1h: mixed.candles1h.map((c) => (c.openTime >= Math.floor(at / HOUR) * HOUR ? garbage(c) : c)),
      candles15m: mixed.candles15m.map((c) => (c.openTime >= at ? garbage(c) : c)),
    });
    const result = runTrendBacktest(data, trendSpec(data));
    expect(upTo(result.signals, at)).toEqual(upTo(full.signals, at));
  });

  it('invariancia por recorte: con los datos cortados en X se decide lo mismo que con los completos hasta X', () => {
    const cuts = [
      trade(full, 0).openedAt + 6 * M5_MS, // con la primera operación abierta
      trade(full, 0).closedAt + 40 * M5_MS, // sin nada abierto
      trade(full, 1).decidedAt, // justo en la decisión de la segunda: la entrada queda sin vela
      trade(full, 1).openedAt + 15 * M5_MS, // con la segunda abierta
      Date.UTC(2024, 0, 6, 0, 30), // con la tercera abierta, después de las 00:00 UTC
    ];
    for (const at of cuts) {
      const cut = cutData(mixed, at);
      const result = runTrendBacktest(cut, { ...spec, period: { ...spec.period, to: cut.to } });
      expect(upTo(result.signals, at)).toEqual(upTo(full.signals, at));
      expect(upTo(result.equity.map((p) => ({ ...p })), at)).toEqual(upTo(full.equity, at));
      const closedInTime = (r: TrendRunResult) => r.trades.filter((t) => t.exitReason !== 'end_of_data' && t.closedAt <= at);
      expect(closedInTime(result)).toEqual(closedInTime(full));
      // La que seguía abierta en X se abrió igual que en la corrida completa.
      for (const open of result.trades.filter((t) => t.exitReason === 'end_of_data')) {
        const same = full.trades.find((t) => t.openedAt === open.openedAt);
        expect(same).toMatchObject({ decidedAt: open.decidedAt, entryPrice: open.entryPrice, stopPrice: open.stopPrice, takeProfitPrice: open.takeProfitPrice, quantity: open.quantity });
      }
    }
  });
});

describe('runTrendBacktest: período', () => {
  it('no mira velas de 5m anteriores a `from` ni decide antes de él', () => {
    const from = jan5(12);
    const result = runTrendBacktest(mixed, { ...spec, period: { from, to: mixed.to } });
    expect(result.signals.every((s) => s.t > from)).toBe(true);
    expect(result.equity[0]?.t).toBe(from + M15_MS);
  });
});
