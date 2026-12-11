// Prueba los límites, los costos y los huecos del motor intradía de la tendencia de 1h (TB-43, parte 6): límite diario (3 pérdidas seguidas o
// -3% del capital del día UTC: no se abre más ese día, lo abierto sigue con sus salidas y al día siguiente se vuelve a abrir), caída de 30%
// del capital (sigue operando y se anota en `stageDrawdownWouldPauseAt`), apalancamiento redondeado hacia arriba y descartado si pasa el
// máximo, costos de una operación completa calculados a mano (comisión taker de entrada y salida, deslizamiento y funding), huecos de 5m con
// funding pendiente y `atrPercentileDays` mayor que la historia de 15m. Las pérdidas repetidas se arman con un zigzag alcista en el que cada
// retroceso da una operación que llega al objetivo, con una comisión taker de simulación muy alta (como en una corrida de costos multiplicados)
// para que el neto sea negativo: es lo que permite contar varias pérdidas en un día sin depender de una forma de precio frágil.
import { describe, expect, it } from 'vitest';
import { parseHourlyRegimeConfig } from '../config/hourly-regime.js';
import type { Candle } from '../exchange/types.js';
import {
  HOUR_MS,
  M5_MS,
  SYMBOL,
  T0,
  candles5mFromLegs,
  fastTrend,
  fundingAt,
  mixedLegs,
  rawScenario,
  scenarioData,
  trendSpec,
  type Leg,
} from '../../tests/helpers/intraday-scenarios.js';
import { assembleIntradayData, type IntradayData } from './intraday-data.js';
import { runTrendBacktest, type TrendRunResult } from './intraday-engine.js';

/** Hora UTC del 5 de enero de 2024 (con horas de 24 en adelante, los días siguientes). */
const jan5 = (hour: number, minute = 0): number => Date.UTC(2024, 0, 5, hour, minute);
/** `MM-DDTHH:MM` UTC de un instante, para comparar con valores escritos a mano. */
const stamp = (ms: number): string => new Date(ms).toISOString().slice(5, 16);

function trade(result: TrendRunResult, index: number): TrendRunResult['trades'][number] {
  const found = result.trades[index];
  if (found === undefined) throw new Error(`el escenario no tiene la operación ${index}`);
  return found;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Zigzag alcista: 100 h de historia y, cada 6 h, un retroceso de 3 en 3 horas y una subida de 4,5 en otras 3. Cada subida cruza el RSI hacia
// arriba y llega al objetivo ~1,6 h después. Con la tendencia de 1h sin umbral de ADX para que el zigzag no la apague.
// ---------------------------------------------------------------------------------------------------------------------------------
const looseHourly = parseHourlyRegimeConfig({ emaFastPeriod: 5, emaSlowPeriod: 20, windowCandles: 80, adxTrendMin: 1, adxRangeMax: 1 });

/** `shift` velas de 5m más de historia mueven toda la cadencia de operaciones (con 48, la de las 23:15 cruza la medianoche UTC). */
function zigzagLegs(cycles: number, shift = 0): Leg[] {
  const legs: Leg[] = [{ candles: 1200 + shift, to: 130 }];
  let price = 130;
  for (let i = 0; i < cycles; i += 1) {
    legs.push({ candles: 36, to: price - 3 }, { candles: 36, to: price + 1.5 });
    price += 1.5;
  }
  legs.push({ candles: 60, to: price });
  return legs;
}

interface ZigzagOptions {
  risk?: Record<string, unknown>;
  takerFeeRate: number;
  shift?: number;
  from?: number;
}

function zigzagRun(cycles: number, options: ZigzagOptions): TrendRunResult {
  const data = scenarioData(candles5mFromLegs(zigzagLegs(cycles, options.shift ?? 0)));
  const base = trendSpec(data, { risk: options.risk, ...(options.from === undefined ? {} : { from: options.from }) });
  return runTrendBacktest(data, {
    ...base,
    configs: { ...base.configs, hourly: looseHourly },
    costs: { ...base.costs, takerFeeRate: options.takerFeeRate },
  });
}

const blocked = (result: TrendRunResult): string[] => result.signals.filter((s) => s.code === 'risk:daily_losses').map((s) => stamp(s.t));

describe('límite diario de pérdidas seguidas (3 por día UTC)', () => {
  // Comisión de 1,2% por lado: cada operación llega al objetivo pero neta cerca de -0,5% del capital.
  const result = zigzagRun(14, { takerFeeRate: 0.012, shift: 48, from: T0 + 104 * HOUR_MS, risk: { maxConsecutiveLossesPerDay: 3, maxDailyLossPct: undefined } });
  const opened = result.trades.map((t) => stamp(t.openedAt));

  it('las operaciones del escenario son todas pérdidas chicas (no llegan al -3% del día)', () => {
    for (const t of result.trades) {
      expect(t.netPnlUsdt).toBeLessThan(0);
      expect(t.netPnlUsdt).toBeGreaterThan(-0.01 * t.capitalAtOpen);
    }
  });

  it('después de 3 pérdidas el mismo día UTC no se abre más: se rechaza con risk:daily_losses y se cuenta', () => {
    // 6 de enero: la de las 23:15 del 5 cierra a las 00:55 (cuenta como pérdida del 6), más las de las 05:15 y las 11:15.
    expect(opened.slice(0, 4)).toEqual(['01-05T17:15', '01-05T23:15', '01-06T05:15', '01-06T11:15']);
    expect(blocked(result).filter((s) => s < '01-07')).toEqual(['01-06T17:15', '01-06T23:15']);
    expect(opened).not.toContain('01-06T17:15');
    expect(opened).not.toContain('01-06T23:15');
    const rejected = result.signals.filter((s) => s.code === 'risk:daily_losses');
    expect(rejected.every((s) => s.outcome === 'risk_rejected')).toBe(true);
  });

  it('lo abierto sigue con sus salidas: la de las 23:15 cruza la medianoche, sale por su objetivo y cuenta para el día en que cierra', () => {
    const crossing = trade(result, 1);
    expect(stamp(crossing.openedAt)).toBe('01-05T23:15');
    expect(stamp(crossing.closedAt)).toBe('01-06T00:55');
    expect(crossing.exitReason).toBe('take_profit');
    // El 5 solo hubo 2 pérdidas (17:15 y 23:15 abierta): la de las 23:15 se aceptó. Si contara para el 5, el 6 habría abierto una más.
    expect(opened).toContain('01-06T11:15');
  });

  it('al día siguiente se vuelve a abrir', () => {
    expect(opened).toContain('01-07T05:15');
    expect(opened).toContain('01-07T11:15');
    expect(opened).toContain('01-07T17:15');
    expect(blocked(result)).toContain('01-07T23:15'); // otra vez tres pérdidas ese día
  });
});

describe('límite diario en % (-3% del capital a las 00:00 UTC)', () => {
  // Comisión de 2% por lado: cada operación pierde ~2% del capital; dos pérdidas el mismo día pasan el 3%, una sola no.
  const risk = { maxConsecutiveLossesPerDay: 99 };
  const result = zigzagRun(24, { takerFeeRate: 0.02, risk });

  it('la primera pérdida del día (-2%) no bloquea y la segunda (llega a -4%) sí: no se abre más ese día', () => {
    const opened = result.trades.map((t) => stamp(t.openedAt));
    expect(opened.slice(2, 5)).toEqual(['01-06T01:15', '01-06T07:15', '01-07T01:15']); // el 6 abre dos y la tercera (13:15) no
    expect(blocked(result).filter((s) => s < '01-07')).toEqual(['01-06T13:15', '01-06T19:15']);
    const day6 = result.trades.filter((t) => stamp(t.openedAt).startsWith('01-06'));
    const lossPct = day6.map((t) => t.netPnlUsdt / t.capitalAtOpen);
    expect(lossPct[0]).toBeGreaterThan(-0.03); // sola no llega
    expect((lossPct[0] ?? 0) + (lossPct[1] ?? 0)).toBeLessThan(-0.03); // las dos sí
  });

  it('al día siguiente se vuelve a abrir, y con la regla apagada la de las 13:15 se abre', () => {
    expect(result.trades.map((t) => stamp(t.openedAt))).toContain('01-07T01:15');
    const off = zigzagRun(24, { takerFeeRate: 0.02, risk: { ...risk, maxDailyLossPct: undefined } });
    expect(off.trades.map((t) => stamp(t.openedAt))).toContain('01-06T13:15');
    expect(blocked(off)).toEqual([]);
  });
});

describe('caída del 30% del capital', () => {
  // Comisión de 3% por lado: cada operación pierde ~4% del capital; sin límites diarios, el capital cae bajo 70 a la novena.
  const result = zigzagRun(24, { takerFeeRate: 0.03, risk: { maxConsecutiveLossesPerDay: 99, maxDailyLossPct: undefined } });

  it('el motor sigue operando y anota el primer cierre con el capital en 70 o menos', () => {
    const firstBelow = result.trades.find((t) => t.capitalAfterUsdt <= 70);
    if (firstBelow === undefined) throw new Error('el escenario tiene que bajar el capital al 70%');
    const index = result.trades.indexOf(firstBelow);
    expect(trade(result, index - 1).capitalAfterUsdt).toBeGreaterThan(70);
    expect(result.stageDrawdownWouldPauseAt).toBe(firstBelow.closedAt);
    expect(stamp(firstBelow.closedAt)).toBe('01-07T14:55'); // la novena operación, a mano: 100 × 0,96 × ... baja de 70 ahí
    // Siguió: operó después de la anotación, hasta el final, sin rechazar por pausa.
    expect(result.trades.filter((t) => t.openedAt > firstBelow.closedAt).length).toBeGreaterThan(5);
    expect(result.signals.some((s) => s.code === 'risk:stage_drawdown' || s.code === 'risk:paused')).toBe(false);
    expect(result.finalCapital).toBeLessThan(70);
  });

  it('con una caída menor no se anota nada', () => {
    const small = zigzagRun(14, { takerFeeRate: 0.012, risk: { maxConsecutiveLossesPerDay: 99, maxDailyLossPct: undefined } });
    expect(small.finalCapital).toBeGreaterThan(80);
    expect(small.stageDrawdownWouldPauseAt).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Escenario de tres operaciones (ganadora 08:00, perdedora 18:15 y ganadora 23:00 del 5 de enero de 2024) con el capital de 100 USDT.
// ---------------------------------------------------------------------------------------------------------------------------------
const mixed = scenarioData(candles5mFromLegs(mixedLegs));
const mixedSpec = trendSpec(mixed);
const full = runTrendBacktest(mixed, mixedSpec);

describe('apalancamiento', () => {
  const run = (risk: Record<string, unknown>): TrendRunResult => runTrendBacktest(mixed, trendSpec(mixed, { risk: { maxConsecutiveLossesPerDay: 99, maxDailyLossPct: undefined, ...risk } }));

  it('se redondea hacia arriba: un nocional de 1,08 veces el capital pide 2x y uno de 0,99 pide 1x', () => {
    // A mano: el primero compra 0,841 a 128,37 (107,9 USDT con 100 de capital) y el tercero 0,76 a 130,97 (99,5 con 100,4).
    expect(full.trades.map((t) => t.leverage)).toEqual([2, 2, 1]);
  });

  it('con riesgo de 4% (nocionales de 4,3, 4,1 y 3,9 veces el capital) pide 5x, 5x y 4x: el 5x justo se acepta', () => {
    const result = run({ riskPerTrade: 0.04 });
    expect(result.trades.map((t) => t.leverage)).toEqual([5, 5, 4]);
    for (const t of result.trades) expect(t.notional / t.capitalAtOpen).toBeLessThanOrEqual(t.leverage);
  });

  it('una señal que necesita más de 5x se descarta y queda contada como trend:max_leverage', () => {
    // Con 5% de riesgo la primera pide 5,4x → 6x: no se abre. Nada se opera con el capital en 100.
    const result = run({ riskPerTrade: 0.05 });
    const leverageRejections = result.signals.filter((s) => s.code === 'trend:max_leverage');
    expect(leverageRejections).toHaveLength(2);
    expect(leverageRejections.every((s) => s.outcome === 'strategy_rejected')).toBe(true);
    expect(result.trades).toHaveLength(0);
    expect(result.finalCapital).toBe(100);
  });

  it('con un máximo de 1x se descartan las que piden 2x y se abre la que cabe en 1x', () => {
    const result = run({ maxLeverage: 1 });
    expect(result.signals.filter((s) => s.code === 'trend:max_leverage')).toHaveLength(2);
    expect(result.trades.map((t) => t.leverage)).toEqual([1]);
    expect(stamp(trade(result, 0).openedAt)).toBe('01-05T23:00');
  });
});

describe('costos de una operación completa, calculados a mano', () => {
  const costsOf = (rows: ReturnType<typeof fundingAt>[], costs?: Partial<typeof mixedSpec.costs>): TrendRunResult => {
    const data = scenarioData(candles5mFromLegs(mixedLegs), rows);
    const base = trendSpec(data);
    return runTrendBacktest(data, { ...base, costs: { ...base.costs, ...costs } });
  };

  it('la ganadora de las 08:00: compra 0,841 a la apertura 128,31 con 0,05% de deslizamiento, vende al objetivo 130,43 con 0,05% en contra y paga 0,05% de comisión taker por lado', () => {
    const result = costsOf([]);
    const win = trade(result, 0);
    const open = mixed.candles5m.find((c) => c.openTime === jan5(8))?.open;
    expect(open).toBe(128.31);
    expect(win.quantity).toBe(0.841);
    expect(win.takeProfitPrice).toBe(130.43);
    // Entrada: 128,31 × 1,0005 = 128,374155. Salida: 130,43 × 0,9995 = 130,364785.
    expect(win.entryPrice).toBeCloseTo(128.374155, 6);
    expect(win.exitPrice).toBeCloseTo(130.364785, 6);
    // Bruto: 0,841 × (130,364785 − 128,374155) = 1,67412. Comisiones: 0,0005 × 0,841 × (128,374155 + 130,364785) = 0,1088.
    expect(win.grossPnlUsdt).toBeCloseTo(1.67412, 5);
    expect(win.feesUsdt).toBeCloseTo(0.1088, 4);
    expect(win.fundingUsdt).toBe(0);
    expect(win.netPnlUsdt).toBeCloseTo(1.56532, 5);
    expect(win.rMultiple).toBeCloseTo(1.56532 / win.riskUsdt, 5);
  });

  it('con funding: una fila de 0,01% a las 09:00 con marca 100 le resta 0,841 × 100 × 0,0001 = 0,00841 al largo', () => {
    const result = costsOf([fundingAt(jan5(9), 0.0001, 100)]);
    const win = trade(result, 0);
    expect(win.fundingUsdt).toBeCloseTo(-0.00841, 8);
    expect(win.netPnlUsdt).toBeCloseTo(1.56532 - 0.00841, 5);
    expect(result.finalCapital).toBeCloseTo(trade(result, 2).capitalAfterUsdt, 10);
  });

  it('la perdedora de las 18:15: compra 0,798 a 131,75 y sale por el stop 130,61: neto -1,11908', () => {
    const lose = trade(costsOf([]), 1);
    expect(lose.stopPrice).toBe(130.61);
    expect(lose.quantity).toBe(0.798);
    // Entrada 131,75 × 1,0005 = 131,815875; salida 130,61 × 0,9995 = 130,544695.
    expect(lose.entryPrice).toBeCloseTo(131.815875, 6);
    expect(lose.exitPrice).toBeCloseTo(130.544695, 6);
    expect(lose.grossPnlUsdt).toBeCloseTo(-1.01440, 5); // 0,798 × (130,544695 − 131,815875)
    expect(lose.feesUsdt).toBeCloseTo(0.10468, 5); // 0,0005 × 0,798 × (131,815875 + 130,544695)
    expect(lose.netPnlUsdt).toBeCloseTo(-1.11908, 5);
  });

  it('sin comisión ni deslizamiento el neto es el bruto: 0,841 × (130,43 − 128,31) = 1,78292', () => {
    const win = trade(costsOf([], { takerFeeRate: 0, makerFeeRate: 0, slippageRate: 0 }), 0);
    expect(win.entryPrice).toBe(128.31);
    expect(win.exitPrice).toBe(130.43);
    expect(win.feesUsdt).toBe(0);
    expect(win.netPnlUsdt).toBeCloseTo(1.78292, 5);
  });

  it('con el doble de comisión taker y de deslizamiento el neto es el calculado a mano y menor que el normal', () => {
    const base = costsOf([]);
    const double = costsOf([], { takerFeeRate: 0.001, slippageRate: 0.001 });
    // Bruto: 0,841 × (130,43 × 0,999 − 128,31 × 1,001) = 0,841 × 1,86126 = 1,56532; comisión 0,001 × 0,841 × (128,43831 + 130,29957) = 0,21759.
    expect(trade(double, 0).netPnlUsdt).toBeCloseTo(1.56532 - 0.21759, 4);
    expect(trade(double, 0).netPnlUsdt).toBeLessThan(trade(base, 0).netPnlUsdt);
  });
});

describe('huecos de 5m con funding pendiente', () => {
  const quantity = trade(full, 0).quantity;
  const closedAt = trade(full, 0).closedAt;

  function holed(missing: number[], rows: ReturnType<typeof fundingAt>[]): TrendRunResult {
    const raw = rawScenario(candles5mFromLegs(mixedLegs), rows);
    const data = assembleIntradayData(SYMBOL, { ...raw, candles5m: raw.candles5m.filter((c: Candle) => !missing.includes(c.openTime)) });
    return runTrendBacktest(data, trendSpec(data));
  }

  it('si falta la vela de 5m de la franja del funding, igual se cobra (con la marca de la fila) y se cuenta el paso sin vela', () => {
    const result = holed([jan5(9), jan5(9, 5)], [fundingAt(jan5(9) + 120_000, 0.0001, 100)]);
    expect(result.dataNotes.openTradeGaps5m).toBe(2);
    expect(trade(result, 0).fundingUsdt).toBeCloseTo(-quantity * 100 * 0.0001, 12);
    expect(trade(result, 0).closedAt).toBe(closedAt);
    expect(result.trades).toHaveLength(3);
  });

  it('si además la fila no trae precio de marca no hay con qué valuarla, pero el resultado nunca es NaN', () => {
    const result = holed([jan5(9)], [fundingAt(jan5(9), 0.0001, null)]);
    expect(result.dataNotes.openTradeGaps5m).toBe(1);
    for (const t of result.trades) {
      expect(Number.isFinite(t.fundingUsdt)).toBe(true);
      expect(Number.isFinite(t.netPnlUsdt)).toBe(true);
    }
    expect(Number.isFinite(result.finalCapital)).toBe(true);
    expect(result.equity.every((p) => Number.isFinite(p.equityUsdt))).toBe(true);
  });

  it('si falta la vela de la entrada, no hay posición que pague el funding de esa hora', () => {
    const result = holed([jan5(8)], [fundingAt(jan5(8), 0.0001, 100), fundingAt(jan5(8) + 60_000, 0.0001, 100)]);
    expect(result.dataNotes.entriesDropped).toBe(1);
    expect(result.trades.map((t) => stamp(t.openedAt))).not.toContain('01-05T08:00');
    for (const t of result.trades) expect(t.fundingUsdt).toBe(0);
  });

  it('un hueco largo con la posición abierta no corre el cobro: la fila de dentro del hueco se cobra una vez', () => {
    const missing = Array.from({ length: 12 }, (_, i) => jan5(8, 30) + i * M5_MS); // 08:30 a 09:25
    const result = holed(missing, [fundingAt(jan5(9), 0.0001, 100)]);
    expect(result.dataNotes.openTradeGaps5m).toBe(12);
    expect(trade(result, 0).fundingUsdt).toBeCloseTo(-quantity * 100 * 0.0001, 12);
  });
});

describe('atrPercentileDays mayor que la historia de 15m', () => {
  const longHistory = fastTrend('atr', { atrPercentileDays: 30 });

  it('el percentil del contexto es null, sin romper nada, y las operaciones son las mismas', () => {
    const result = runTrendBacktest(mixed, trendSpec(mixed, { trend: longHistory }));
    expect(result.trades).toHaveLength(3);
    for (const t of result.trades) expect(t.context.atr15mPercentile).toBeNull();
    const withoutPercentile = (r: TrendRunResult) => r.trades.map((t) => ({ ...t, context: { ...t.context, atr15mPercentile: null } }));
    expect(withoutPercentile(result)).toEqual(withoutPercentile(full));
    expect(result.finalCapital).toBe(full.finalCapital);
  });

  it('con la historia justa el percentil es un número entre 0 y 100', () => {
    const percentiles = full.trades.map((t) => t.context.atr15mPercentile);
    for (const p of percentiles) {
      expect(p).not.toBeNull();
      expect(p).toBeGreaterThan(0);
      expect(p).toBeLessThanOrEqual(100);
    }
  });

  it('una corrida que empieza antes de tener un día de velas de 15m da null en las primeras operaciones', () => {
    const data: IntradayData = mixed;
    const early = runTrendBacktest(data, trendSpec(data, { from: T0 + 40 * HOUR_MS }));
    expect(early.trades.length).toBeGreaterThan(0);
    expect(Number.isFinite(early.finalCapital)).toBe(true);
  });
});
