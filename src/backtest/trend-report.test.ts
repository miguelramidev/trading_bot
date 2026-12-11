// Prueba el informe de la tendencia de 1h (TB-43, parte 7) con valores calculados a mano en escenarios chicos: reprecio maker, año por cierre
// (1 de enero 00:00 UTC cuenta en el año nuevo), drawdown por año, descartes por motivo, franja y tramo de validación, y cada rama del veredicto.
import { describe, expect, it } from 'vitest';
import { defaultValidationConfig } from '../config/validation.js';
import type { SignalEvent } from '../metrics/index.js';
import { profitFactorR } from '../metrics/index.js';
import type { TrendRunResult, TrendTrade } from './intraday-engine.js';
import { buildTrendReport, groupDiscards, makerRepricing, renderTrendReport, trendRunReport, trendVerdict, type TrendReportConfig, type TrendReportInput, type TrendStats } from './trend-report.js';
import type { TrendContext } from './trend-context.js';

const config: TrendReportConfig = {
  validation: defaultValidationConfig,
  minTradesForSignificance: 30,
  minTradesForApproval: 100,
  maxDrawdownForApproval: 0.3,
  minProfitFactor: 1.3,
  optimizationFraction: 0.7,
};
const costs = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 };
const DAY = 86_400_000;

const context = (inSchedule: boolean): TrendContext => ({
  asuncion: { date: '2021-01-01', time: '10:00', hour: 10, weekday: 'viernes' },
  inSchedule,
  adx1h: 30,
  ema50: 101,
  ema200: 100,
  priceToEma200Pct: 0.01,
  emaSpreadPct: 0.01,
  dailyTrend: 'alcista',
  dailyTrendRelation: 'a_favor',
  atr15m: 1,
  atr15mPct: 0.01,
  atr15mPercentile: null,
  rsi: 40,
  rsiPrev: 39,
  fundingRateAtDecision: 0,
  fundingUsdt: 0,
  stopPct: 0.02,
  takeProfitPct: 0.04,
  rewardRisk: 2,
  swingIndexAgo: null,
  atrStopPrice: 98,
  atrTakeProfitPrice: 104,
  barsToExit15m: 4,
  durationMinutes: 60,
});

/** Operación con riesgo 1 USDT: `net` es el neto, que coincide con los R. */
function trade(net: number, closedAt: number, over: Partial<TrendTrade> = {}): TrendTrade {
  return {
    id: `t-${closedAt}`,
    strategy: 'trend',
    symbol: 'BTCUSDT',
    side: 'long',
    direction: 'alcista',
    openedAt: closedAt - 3_600_000,
    closedAt,
    decidedAt: closedAt - 3_900_000,
    capitalAtOpen: 100,
    riskUsdt: 1,
    grossPnlUsdt: net,
    feesUsdt: 0,
    fundingUsdt: 0,
    netPnlUsdt: net,
    exitReason: net > 0 ? 'take_profit' : 'stop',
    taken: true,
    entryPrice: 100,
    exitPrice: 100,
    signalClose: 100,
    stopPrice: 99,
    takeProfitPrice: 102,
    quantity: 1,
    notional: 100,
    leverage: 1,
    rMultiple: net,
    capitalAfterUsdt: 100 + net,
    context: context(true),
    ...over,
  };
}

function run(trades: TrendTrade[], over: Partial<TrendRunResult> = {}): TrendRunResult {
  return {
    trades,
    signals: [],
    noSetups: {},
    equity: [],
    finalCapital: 100,
    stageDrawdownWouldPauseAt: null,
    gapSkips: { '15m': 0, '1h': 0, '1h_stale': 0 },
    dataNotes: { entriesDropped: 0, entryCancelledGap: 0, openTradeGaps5m: 0, fundingMarkFallbacks: 0, fundingMarkFromLastCandle: 0, fundingSkippedNoPrice: 0 },
    ...over,
  };
}

describe('profitFactorR', () => {
  it('suma de R ganadores sobre suma de R perdedores; null sin pérdidas; ignora riesgo 0', () => {
    expect(profitFactorR([trade(2, 1), trade(-1, 2), trade(2, 3), trade(-1, 4)])).toBeCloseTo(2, 12); // 4 / 2
    expect(profitFactorR([trade(1, 1), trade(3, 2)])).toBeNull();
    expect(profitFactorR([trade(1, 1), trade(-5, 2, { riskUsdt: 0 }), trade(-2, 3)])).toBeCloseTo(0.5, 12);
    expect(profitFactorR([])).toBeNull();
  });
});

describe('makerRepricing', () => {
  const base = { side: 'long' as const, signalClose: 100, entryPrice: 100.05, quantity: 10, takeProfitPrice: 110, riskUsdt: 5 };

  it('objetivo: entrada al cierre de la señal y salida al objetivo, ambas con comisión maker', () => {
    // taker original: 100,05·10·0,0005 + 109,945·10·0,0005 = 1,049975
    const original = trade(0, 1, { ...base, exitReason: 'take_profit', exitPrice: 109.945, feesUsdt: 1.049975, grossPnlUsdt: 98.95 });
    const m = makerRepricing(original, costs);
    expect(m.entryPrice).toBe(100);
    expect(m.exitPrice).toBe(110);
    expect(m.grossPnlUsdt).toBeCloseTo(100, 10); // (110 − 100) · 10
    expect(m.feesUsdt).toBeCloseTo(0.42, 10); // 100·10·0,0002 + 110·10·0,0002
    expect(m.netPnlUsdt).toBeCloseTo(99.58, 10);
    expect(m.rMultiple).toBeCloseTo(19.916, 10);
    expect(m.riskUsdt).toBe(5);
  });

  it('stop: cambia solo la entrada; la comisión de salida taker y el precio de salida quedan', () => {
    const original = trade(0, 1, { ...base, exitReason: 'stop', exitPrice: 94.9525, feesUsdt: 0.50025 + 0.4747625, grossPnlUsdt: -50.975 });
    const m = makerRepricing(original, costs);
    expect(m.exitPrice).toBe(94.9525);
    expect(m.grossPnlUsdt).toBeCloseTo(-50.475, 10); // (94,9525 − 100) · 10
    expect(m.feesUsdt).toBeCloseTo(0.2 + 0.4747625, 10);
    expect(m.netPnlUsdt).toBeCloseTo(-51.1497625, 9);
  });

  it('corto: el signo invierte el bruto y el funding se conserva', () => {
    const original = trade(0, 1, { side: 'short', signalClose: 100, entryPrice: 99.95, quantity: 10, takeProfitPrice: 90, riskUsdt: 5, exitReason: 'take_profit', exitPrice: 90.045, fundingUsdt: 0.3, feesUsdt: 1 });
    const m = makerRepricing(original, costs);
    expect(m.grossPnlUsdt).toBeCloseTo(100, 10); // (100 − 90) · 10
    expect(m.feesUsdt).toBeCloseTo(0.2 + 0.18, 10);
    expect(m.netPnlUsdt).toBeCloseTo(100 - 0.38 + 0.3, 10);
  });
});

describe('trendRunReport', () => {
  it('el cierre del 1 de enero a las 00:00 UTC cuenta en el año nuevo', () => {
    const jan1 = Date.UTC(2022, 0, 1);
    const report = trendRunReport(run([trade(1, jan1 - 1), trade(-1, jan1)]), 100, config);
    expect(Object.keys(report.byYear)).toEqual(['2021', '2022']);
    expect(report.byYear['2021']?.n).toBe(1);
    expect(report.byYear['2022']?.n).toBe(1);
    expect(report.byYear['2022']?.expectancyR).toBe(-1);
  });

  it('total: n, aciertos, expectativa, PF, racha y t con valores a mano', () => {
    const t0 = Date.UTC(2021, 0, 2);
    const trades = [trade(2, t0), trade(-1, t0 + 1), trade(2, t0 + 2), trade(-1, t0 + 3), trade(-1, t0 + 4)];
    const { total } = trendRunReport(run(trades), 100, config);
    expect(total.n).toBe(5);
    expect(total.winRate).toBeCloseTo(0.4, 12);
    expect(total.expectancyR).toBeCloseTo(0.2, 12); // 1 / 5
    expect(total.profitFactor).toBeCloseTo(4 / 3, 12);
    expect(total.profitFactorR).toBeCloseTo(4 / 3, 12);
    expect(total.longestLosingStreak).toBe(2);
    // R = [2, −1, 2, −1, −1]: media 0,2; suma de cuadrados 3,24·2 + 1,44·3 = 10,8; desvío muestral = sqrt(10,8 / 4) = sqrt(2,7); t = 0,2 / (sqrt(2,7) / sqrt(5))
    expect(total.significance.t).toBeCloseTo(0.2 / (Math.sqrt(2.7) / Math.sqrt(5)), 10);
  });

  it('el drawdown de un año usa el patrimonio al inicio del año como pico', () => {
    const jan1 = Date.UTC(2022, 0, 1);
    const equity = [
      { t: jan1 - DAY, equityUsdt: 110 },
      { t: jan1 + DAY, equityUsdt: 105 },
      { t: jan1 + 2 * DAY, equityUsdt: 99 },
    ];
    const report = trendRunReport(run([trade(-1, jan1 + 2 * DAY)], { equity }), 100, config);
    expect(report.byYear['2022']?.maxDrawdownPct).toBeCloseTo(11 / 110, 12);
    expect(report.byYear['2022']?.maxDrawdownUsdt).toBeCloseTo(11, 12);
  });

  it('descartes por código, por año de la decisión, con los huecos y los motivos de salida', () => {
    const t2021 = Date.UTC(2021, 5, 1);
    const t2022 = Date.UTC(2022, 5, 1);
    const ev = (t: number, outcome: SignalEvent['outcome'], code?: string): SignalEvent => ({ t, strategy: 'trend', symbol: 'BTCUSDT', outcome, ...(code ? { code } : {}) });
    const signals = [
      ev(t2021, 'strategy_rejected', 'trend:max_leverage'),
      ev(t2021, 'strategy_rejected', 'trend:min_qty'),
      ev(t2022, 'strategy_rejected', 'trend:min_notional'),
      ev(t2022, 'risk_rejected', 'risk:daily_losses'),
      ev(t2022, 'risk_rejected', 'risk:daily_losses'),
      ev(t2022, 'skipped_gap'),
      ev(t2022, 'taken'),
      ev(t2022, 'strategy_rejected', 'trend:otro'),
    ];
    const report = trendRunReport(run([trade(1, t2022), trade(-1, t2022 + 1)], { signals, dataNotes: { entriesDropped: 2, entryCancelledGap: 0, openTradeGaps5m: 1, fundingMarkFallbacks: 0, fundingMarkFromLastCandle: 0, fundingSkippedNoPrice: 0 } }), 100, config);
    expect(report.discards.total).toEqual({
      'trend:max_leverage': 1,
      'trend:min_qty': 1,
      'trend:min_notional': 1,
      'risk:daily_losses': 2,
      skipped_gap: 1,
      'trend:otro': 1,
      entries_dropped: 2,
      open_trade_gaps_5m: 1,
    });
    expect(report.discards.byYear['2021']).toEqual({ 'trend:max_leverage': 1, 'trend:min_qty': 1 });
    expect(report.discards.byYear['2022']?.['risk:daily_losses']).toBe(2);
    const count = (label: string): number | undefined => report.discards.groups.find((g) => g.label === label)?.count;
    expect(count('Cantidad por debajo del mínimo')).toBe(2);
    expect(count('Huecos')).toBe(4); // 1 + 2 + 1
    expect(count('Límite diario')).toBe(2);
    expect(count('trend:otro')).toBe(1);
    expect(report.exitReasons).toEqual({ take_profit: 1, stop: 1 });
  });

  it('un grupo sin casos sale con 0', () => {
    expect(groupDiscards({}).every((g) => g.count === 0)).toBe(true);
  });
});

describe('buildTrendReport: informativo', () => {
  const period = { from: Date.UTC(2021, 0, 1), to: Date.UTC(2021, 0, 11) };
  // 70% de 10 días = 7 días: el corte es el 8 de enero a las 00:00 UTC.
  const cut = Date.UTC(2021, 0, 8);
  const trades = [
    trade(2, cut - DAY, { context: context(true) }),
    trade(-1, cut + DAY, { context: context(false) }),
    trade(3, cut + 2 * DAY, { context: context(true) }),
  ];
  const input = { base: run(trades), costsX2: run([]), costs, initialCapital: 100, period, config } as unknown as TrendReportInput;

  it('franja: solo las operaciones dentro; tramo de validación: abiertas desde el corte', () => {
    const { informative } = buildTrendReport(input);
    expect(informative.schedule.n).toBe(2);
    expect(informative.schedule.expectancyR).toBeCloseTo(2.5, 12);
    expect(informative.validationTail.from).toBe(cut);
    expect(informative.validationTail.n).toBe(2); // la primera abrió una hora antes del 7 de enero
    expect(informative.validationTail.expectancyR).toBeCloseTo(1, 12); // (−1 + 3) / 2
  });

  it('maker: sobre las mismas operaciones (mismo n)', () => {
    expect(buildTrendReport(input).informative.maker.n).toBe(3);
  });

  it('la consola trae las secciones del diseño en orden', () => {
    const text = renderTrendReport({ ...input, data: { symbol: 'BTCUSDT', candles5m: [], candles15m: [], candles1h: [], candles1d: [], funding: [] }, stop: 'atr', variants: { grid: 0, dca: 0, trend: 1 } } as unknown as TrendReportInput);
    const titles = ['Qué mide', 'Datos', 'Variantes', 'Resultado total', 'Costos ×2', 'Descartes', 'Informativo', 'Veredicto'];
    const positions = titles.map((t) => text.indexOf(`== ${t}`));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(text).toContain('no habilita dinero real');
  });
});

describe('trendVerdict', () => {
  const passing: TrendStats = {
    n: 150,
    winRate: 0.5,
    expectancyUsdt: 1,
    expectancyR: 0.3,
    profitFactor: 1.5,
    profitFactorR: 1.5,
    maxDrawdownPct: 0.2,
    maxDrawdownUsdt: 20,
    longestLosingStreak: 4,
    netPnlUsdt: 150,
    feesUsdt: 10,
    fundingUsdt: 0,
    significance: { n: 150, mean: 0.3, t: 3.5, conclusive: true, tradesNeeded: 120 },
  };
  const verdictOf = (over: Partial<TrendStats>) => trendVerdict({ ...passing, ...over }, config);

  it('aprobada con las cinco condiciones', () => {
    const v = verdictOf({});
    expect(v.result).toBe('aprobada');
    expect(v.failing).toEqual([]);
    expect(v.conditions.map((c) => c.name)).toEqual(['expectancy', 'profitFactor', 'significance', 'trades', 'drawdown']);
  });

  it('descartada con expectativa en R negativa, aunque falle más', () => {
    expect(verdictOf({ expectancyR: -0.1, significance: { n: 150, mean: -0.1, t: -1, conclusive: false, tradesNeeded: null } }).result).toBe('descartada');
  });

  it('no concluyente si falla la significancia (t = 3 no supera el umbral) o las operaciones', () => {
    expect(verdictOf({ significance: { n: 150, mean: 0.3, t: 3, conclusive: false, tradesNeeded: 120 } }).result).toBe('no concluyente');
    expect(verdictOf({ n: 99, significance: { n: 99, mean: 0.3, t: 3.5, conclusive: true, tradesNeeded: 90 } }).failing).toEqual(['trades']);
    expect(verdictOf({ n: 99 }).result).toBe('no concluyente');
  });

  it('no aprobada si solo falla el PF o el drawdown (y el PF exactamente en el mínimo falla)', () => {
    expect(verdictOf({ profitFactor: 1.3 })).toMatchObject({ result: 'no aprobada', failing: ['profitFactor'] });
    expect(verdictOf({ maxDrawdownPct: 0.3 })).toMatchObject({ result: 'no aprobada', failing: ['drawdown'] });
    expect(verdictOf({ maxDrawdownPct: 0.2999 }).result).toBe('aprobada');
  });

  it('no aprobada con expectativa exactamente 0', () => {
    expect(verdictOf({ expectancyR: 0 })).toMatchObject({ result: 'no aprobada', failing: ['expectancy'] });
  });

  it('sin pérdidas (PF null) con operaciones pasa la condición del PF', () => {
    expect(verdictOf({ profitFactor: null }).result).toBe('aprobada');
  });

  it('siempre trae la frase de la hipótesis', () => {
    expect(verdictOf({}).reminder).toContain('no concluyente');
  });
});
