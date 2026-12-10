// Prueba advise (TB-16), la cadena compartida régimen -> plan -> resumen -> riesgo: cada tipo de resultado
// (none, strategy_rejected, risk_rejected, signal), la pausa por caída de la etapa, que no mute la entrada y que sea determinista.
// Desde TB-33 también el breakout de tendencia: plan largo y corto, no_setup, rechazos con prefijo y régimen derivado de la tendencia diaria.
import { describe, expect, it } from 'vitest';
import { defaultBreakoutConfig as breakoutDefaults } from '../config/breakout.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import { INTERVAL_MS, type Candle } from '../exchange/types.js';
import type { Regime, RegimeReading } from '../regime/detector.js';
import type { RiskState } from '../risk/rules.js';
import { fourHourSeries, hourlySeries, mirror, solFilters } from '../../tests/fixtures/dca/candles.js';
import type { DcaBar } from '../strategies/dca/types.js';
import { countSignals } from '../metrics/signals.js';
import type { SignalEvent } from '../metrics/types.js';
import { advise, BREAKOUT_ARCHIVED_REASON, GRID_PAUSED_REASON, type BotAdviseInput, type BreakoutAdviseInput } from './advise.js';

/** El breakout viene archivado y en 1d (TB-34); estas pruebas parten de la variante 4h habilitada. */
const defaultBreakoutConfig = { ...breakoutDefaults, enabled: true, timeframe: '4h' as const };

const NOW = Date.UTC(2024, 0, 13, 12, 0, 0);

function toCandles(bars: readonly DcaBar[], interval: '1h' | '4h', spanMs: number): Candle[] {
  return bars.map((b) => ({
    symbol: 'SOLUSDT',
    interval,
    openTime: b.openTime,
    closeTime: b.openTime + spanMs - 1,
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: 1000,
    quoteVolume: 150000,
    trades: 100,
  }));
}

function reading(confirmed: Regime): RegimeReading {
  return {
    raw: confirmed,
    confirmed,
    values: { close: 150, emaFast: 150, emaSlow: 150, adx: 15, bbWidth: 0.02, bbWidthMedian: 0.03 },
  };
}

/** 60 velas de 4h iguales: rango 148-152, cierre 150 (la fixture del plan de Grid). */
function flat4h(): Candle[] {
  const bars: DcaBar[] = Array.from({ length: 60 }, (_, i) => ({ openTime: i * 14_400_000, open: 150, high: 152, low: 148, close: 150 }));
  return toCandles(bars, '4h', 14_400_000);
}

/** El Grid viene pausado por defecto (TB-28): las pruebas de su plan lo habilitan. */
const enabledGrid = { ...defaultGridConfig, enabled: true };

const okRisk: RiskState = { openBots: 0, closedResults: [], stageStartCapital: 200, currentCapital: 200, paused: false, now: NOW };

function gridInput(overrides: Partial<BotAdviseInput> = {}): BotAdviseInput {
  return {
    strategy: 'grid',
    candles1h: [],
    candles4h: flat4h(),
    regime: reading('lateral'),
    dailyTrend: 'ninguna',
    fundingRate: 0.0001,
    filters: solFilters,
    capital: 20,
    riskState: { ...okRisk, stageStartCapital: 20, currentCapital: 20 },
    configs: { grid: enabledGrid, dca: defaultDcaConfig, risk: defaultRiskConfig },
    ...overrides,
  };
}

function dcaInput(side: 'long' | 'short' = 'long', overrides: Partial<BotAdviseInput> = {}): BotAdviseInput {
  const long = side === 'long';
  const h1 = hourlySeries({ pullbackBars: 6 });
  const h4 = fourHourSeries();
  return {
    strategy: 'dca',
    candles1h: toCandles(long ? h1 : mirror(h1), '1h', 3_600_000),
    candles4h: toCandles(long ? h4 : mirror(h4), '4h', 14_400_000),
    regime: reading(long ? 'tendencia_alcista' : 'tendencia_bajista'),
    dailyTrend: long ? 'alcista' : 'bajista',
    fundingRate: 0.0001,
    filters: solFilters,
    capital: 200,
    riskState: okRisk,
    configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig },
    ...overrides,
  };
}

describe('advise: none', () => {
  it('grid pausado (enabled false): none/grid_paused con motivo, sin plan, con régimen lateral o no', () => {
    const configs = { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig };
    const expected = { kind: 'none', code: 'grid_paused', reason: GRID_PAUSED_REASON };
    expect(advise(gridInput({ configs }))).toEqual(expected);
    expect(advise(gridInput({ configs, regime: reading('tendencia_alcista') }))).toEqual(expected);
  });

  it('grid pausado con velas insuficientes: grid_paused (la pausa se mira antes que las velas)', () => {
    const configs = { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig };
    const expected = { kind: 'none', code: 'grid_paused', reason: GRID_PAUSED_REASON };
    expect(advise(gridInput({ configs, candles4h: [] }))).toEqual(expected);
    expect(advise(gridInput({ configs, candles4h: flat4h().slice(-10) }))).toEqual(expected);
  });

  it('los grid_paused no suman a emitted en countSignals (solo se registran los eventos con setup)', () => {
    const configs = { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig };
    const events: SignalEvent[] = [];
    for (let t = 0; t < 3; t++) {
      const advice = advise(gridInput({ configs }));
      expect(advice.kind).toBe('none');
      // Igual que el motor: un `none` no genera evento.
      if (advice.kind !== 'none') events.push({ t, strategy: 'grid', symbol: 'SOLUSDT', outcome: 'taken' });
    }
    const summary = countSignals(events);
    expect(summary.emitted).toBe(0);
    expect(summary.rejected).toEqual({});
    expect(summary.byStrategy).toEqual({});
  });

  it('grid con régimen no lateral: not_lateral', () => {
    for (const r of ['tendencia_alcista', 'tendencia_bajista', 'dudoso'] as const) {
      expect(advise(gridInput({ regime: reading(r) }))).toEqual({ kind: 'none', code: 'not_lateral' });
    }
  });

  it('dca en lateral o dudoso: regime_not_trending', () => {
    for (const r of ['lateral', 'dudoso'] as const) {
      expect(advise(dcaInput('long', { regime: reading(r) }))).toEqual({ kind: 'none', code: 'regime_not_trending' });
    }
  });

  it('dca long con tendencia diaria bajista o sin tendencia: none con motivo, no cuenta como señal ni como rechazo', () => {
    const against = advise(dcaInput('long', { dailyTrend: 'bajista' }));
    expect(against).toMatchObject({ kind: 'none', code: 'daily_trend_against' });
    expect(against.kind === 'none' && against.reason).toMatch(/bajista/);
    const none = advise(dcaInput('long', { dailyTrend: 'ninguna' }));
    expect(none).toMatchObject({ kind: 'none', code: 'daily_trend_none' });
    expect(none.kind === 'none' && none.reason).toMatch(/tendencia diaria/);
  });

  it('dca short con tendencia diaria alcista o sin tendencia: none con motivo', () => {
    expect(advise(dcaInput('short', { dailyTrend: 'alcista' }))).toMatchObject({ kind: 'none', code: 'daily_trend_against' });
    expect(advise(dcaInput('short', { dailyTrend: 'ninguna' }))).toMatchObject({ kind: 'none', code: 'daily_trend_none' });
  });

  it('la tendencia diaria no afecta al grid', () => {
    for (const dailyTrend of ['alcista', 'bajista', 'ninguna'] as const) {
      expect(advise(gridInput({ configs: { grid: enabledGrid, dca: defaultDcaConfig, risk: defaultRiskConfig }, dailyTrend })).kind).toBe('signal');
    }
  });

  it('dca con sin_datos (canal diario sin completar): none/daily_trend_no_data con motivo', () => {
    const advice = advise(dcaInput('long', { dailyTrend: 'sin_datos' }));
    expect(advice).toMatchObject({ kind: 'none', code: 'daily_trend_no_data' });
    expect(advice.kind === 'none' && advice.reason).toMatch(/tendencia diaria/);
  });

  it('con el filtro diario apagado en la config el dca ignora la tendencia diaria', () => {
    const configs = { grid: defaultGridConfig, dca: { ...defaultDcaConfig, dailyTrendFilter: false }, risk: defaultRiskConfig };
    expect(advise(dcaInput('long', { dailyTrend: 'bajista', configs })).kind).toBe('signal');
    expect(advise(dcaInput('short', { dailyTrend: 'sin_datos', configs })).kind).toBe('signal');
  });

  it('dca sin retroceso: no_pullback', () => {
    const candles1h = toCandles(hourlySeries({ pullbackBars: 0 }), '1h', 3_600_000);
    expect(advise(dcaInput('long', { candles1h }))).toEqual({ kind: 'none', code: 'no_pullback' });
  });

  it('pocas velas: insufficient_candles en grid y en dca (sin lanzar)', () => {
    expect(advise(gridInput({ candles4h: flat4h().slice(-10) }))).toEqual({ kind: 'none', code: 'insufficient_candles' });
    expect(advise(gridInput({ candles4h: [] }))).toEqual({ kind: 'none', code: 'insufficient_candles' });
    const d = dcaInput();
    expect(advise({ ...d, candles1h: d.candles1h.slice(-50) })).toEqual({ kind: 'none', code: 'insufficient_candles' });
    expect(advise({ ...d, candles1h: [], candles4h: [] })).toEqual({ kind: 'none', code: 'insufficient_candles' });
  });
});

describe('advise: strategy_rejected', () => {
  it('grid habilitado (enabled true) con el mismo setup arma la señal', () => {
    expect(advise(gridInput()).kind).toBe('signal');
  });

  it('dca no se ve afectado por la pausa del grid', () => {
    expect(advise(dcaInput()).kind).toBe('signal');
  });

  it('grid con capital chico: grid:min_notional_per_grid con motivo', () => {
    const advice = advise(gridInput({ capital: 5 }));
    expect(advice).toMatchObject({ kind: 'strategy_rejected', code: 'grid:min_notional_per_grid' });
    if (advice.kind === 'strategy_rejected') expect(advice.reason.length).toBeGreaterThan(10);
  });

  it('grid con funding extremo: grid:funding_extreme', () => {
    expect(advise(gridInput({ fundingRate: 0.0005 }))).toMatchObject({ kind: 'strategy_rejected', code: 'grid:funding_extreme' });
    expect(advise(gridInput({ fundingRate: -0.0005 }))).toMatchObject({ kind: 'strategy_rejected', code: 'grid:funding_extreme' });
  });

  it('dca con capital inválido: dca:invalid_input', () => {
    const advice = advise(dcaInput('long', { capital: 0 }));
    expect(advice).toMatchObject({ kind: 'strategy_rejected', code: 'dca:invalid_input' });
    if (advice.kind === 'strategy_rejected') expect(advice.reason.length).toBeGreaterThan(0);
  });

  it('dca con NaN en las velas: dca:invalid_input y nunca signal', () => {
    const d = dcaInput();
    const candles1h = d.candles1h.map((c, i) => (i === d.candles1h.length - 1 ? { ...c, close: Number.NaN } : c));
    expect(advise({ ...d, candles1h })).toMatchObject({ kind: 'strategy_rejected', code: 'dca:invalid_input' });
  });
});

describe('advise: risk_rejected', () => {
  it('base válida: dca es señal', () => {
    expect(advise(dcaInput()).kind).toBe('signal');
  });

  it('max_open_bots: con cualquier capital, ninguno abierto deja pasar y uno abierto rechaza', () => {
    expect(advise(dcaInput('long', { riskState: { ...okRisk, openBots: 0 } })).kind).toBe('signal');
    const advice = advise(dcaInput('long', { riskState: { ...okRisk, openBots: 1 } }));
    expect(advice).toMatchObject({ kind: 'risk_rejected', code: 'risk:max_open_bots' });
    expect(advice).not.toHaveProperty('pause');
  });

  it('daily_losses: pérdidas seguidas del día UTC de now', () => {
    const loss = (h: number) => ({ closedAt: Date.UTC(2024, 0, 13, h), outcome: 'loss' as const });
    const streak = Array.from({ length: defaultRiskConfig.maxConsecutiveLossesPerDay }, (_, i) => loss(i + 1));
    expect(advise(dcaInput('long', { riskState: { ...okRisk, closedResults: streak } }))).toMatchObject({
      kind: 'risk_rejected',
      code: 'risk:daily_losses',
    });
    // las mismas pérdidas del día anterior no cuentan
    const yesterday = streak.map((r) => ({ ...r, closedAt: r.closedAt - 86_400_000 }));
    expect(advise(dcaInput('long', { riskState: { ...okRisk, closedResults: yesterday } })).kind).toBe('signal');
  });

  it('stage_drawdown: rechaza con pause: true', () => {
    const advice = advise(dcaInput('long', { riskState: { ...okRisk, currentCapital: 200 * (1 - defaultRiskConfig.stageDrawdownPause) } }));
    expect(advice).toMatchObject({ kind: 'risk_rejected', code: 'risk:stage_drawdown', pause: true });
  });

  it('paused: rechaza sin pause (ya está pausado)', () => {
    const advice = advise(dcaInput('long', { riskState: { ...okRisk, paused: true } }));
    expect(advice).toMatchObject({ kind: 'risk_rejected', code: 'risk:paused' });
    expect(advice).not.toHaveProperty('pause');
  });

  it('pause: true solo aparece con stage_drawdown', () => {
    const states: RiskState[] = [
      { ...okRisk, openBots: 3 },
      { ...okRisk, paused: true },
      { ...okRisk, currentCapital: 1 },
    ];
    for (const riskState of states) {
      const a = advise(dcaInput('long', { riskState }));
      if (a.kind === 'risk_rejected') expect(Boolean(a.pause)).toBe(a.code === 'risk:stage_drawdown');
    }
  });

  it('estado de riesgo inválido (capital inicial 0): risk:invalid_input', () => {
    expect(advise(dcaInput('long', { riskState: { ...okRisk, stageStartCapital: 0 } }))).toMatchObject({
      kind: 'risk_rejected',
      code: 'risk:invalid_input',
    });
  });
});

describe('advise: signal', () => {
  it('dca long: señal con stop, plan long y resumen dca', () => {
    const advice = advise(dcaInput('long'));
    expect(advice.kind).toBe('signal');
    if (advice.kind !== 'signal') return;
    expect(advice.summary).toMatchObject({ strategy: 'dca', hasStop: true, regime: 'tendencia_alcista', capital: 200, fundingRate: 0.0001 });
    expect(advice.plan).toMatchObject({ symbol: 'SOLUSDT', side: 'long' });
    expect((advice.plan as { stopPrice: number }).stopPrice).toBeGreaterThan(0);
  });

  it('dca short: señal con stop por encima de la entrada', () => {
    const advice = advise(dcaInput('short'));
    expect(advice.kind).toBe('signal');
    if (advice.kind !== 'signal') return;
    expect(advice.summary.hasStop).toBe(true);
    const plan = advice.plan as { side: string; stopPrice: number; entryPrice: number };
    expect(plan.side).toBe('short');
    expect(plan.stopPrice).toBeGreaterThan(plan.entryPrice);
  });

  it('grid lateral: señal con rango 148-152, 4 grillas y los dos stops', () => {
    const advice = advise(gridInput());
    expect(advice.kind).toBe('signal');
    if (advice.kind !== 'signal') return;
    expect(advice.summary).toMatchObject({ strategy: 'grid', hasStop: true, regime: 'lateral', capital: 20 });
    expect(advice.plan).toMatchObject({ lowerPrice: 148, upperPrice: 152, grids: 4, stopBottomPrice: 144, stopTopPrice: 156 });
  });

  it('toda señal tiene stop', () => {
    const inputs = [gridInput(), dcaInput('long'), dcaInput('short'), gridInput({ capital: 50 })];
    const signals = inputs.map(advise).filter((a) => a.kind === 'signal');
    expect(signals.length).toBeGreaterThan(0);
    for (const a of signals) expect(a.kind === 'signal' && a.summary.hasStop).toBe(true);
  });
});

describe('advise: pureza', () => {
  it.each([
    ['grid', () => gridInput()],
    ['dca', () => dcaInput('long')],
  ])('%s: no muta la entrada y la misma entrada da el mismo resultado', (_name, make) => {
    const input = make();
    const snapshot = structuredClone(input);
    const first = advise(input);
    const second = advise(input);
    expect(input).toEqual(snapshot);
    expect(second).toEqual(first);
    expect(advise(structuredClone(snapshot))).toEqual(first);
  });

  it('no usa velas futuras: agregar una vela distinta al final cambia solo lo que depende de ella', () => {
    const base = dcaInput();
    const withoutLast = { ...base, candles1h: base.candles1h.slice(0, -1) };
    // sin la vela de confirmación el resultado ya no es la misma señal
    expect(advise(withoutLast)).not.toEqual(advise(base));
  });
});

// --- Breakout de tendencia (TB-33) ---

/** Velas de la temporalidad: 100 tranquilas (rango 99-101, ATR 2) y la última, que pisa `last` (por defecto cierra en 101,5, arriba del canal). */
function breakoutCandles(interval: '4h' | '1d', last: Partial<Candle> = {}): Candle[] {
  const ms = INTERVAL_MS[interval];
  const t0 = Date.UTC(2024, 0, 1);
  const make = (i: number, values: Pick<Candle, 'open' | 'high' | 'low' | 'close'>): Candle => ({
    symbol: 'SOLUSDT',
    interval,
    openTime: t0 + i * ms,
    closeTime: t0 + (i + 1) * ms - 1,
    volume: 1000,
    quoteVolume: 150000,
    trades: 100,
    ...values,
  });
  const candles = Array.from({ length: 100 }, (_, i) => make(i, { open: 100, high: 101, low: 99, close: 100 }));
  candles.push({ ...make(100, { open: 101, high: 102, low: 100, close: 101.5 }), ...last });
  return candles;
}

/** T de las pruebas del breakout: el cierre de la última vela (la 101, que abre en el día 1 + 100 velas). */
const CLOSE_4H = Date.UTC(2024, 0, 1) + 101 * INTERVAL_MS['4h'];
const CLOSE_1D = Date.UTC(2024, 0, 1) + 101 * INTERVAL_MS['1d'];
const breakoutRisk: RiskState = { ...okRisk, stageStartCapital: 50, currentCapital: 50, now: CLOSE_4H };

function breakoutInput(overrides: Partial<BreakoutAdviseInput> = {}): BreakoutAdviseInput {
  return {
    strategy: 'breakout',
    candles4h: breakoutCandles('4h'),
    candles1d: breakoutCandles('1d'),
    dailyTrend: 'alcista',
    fundingRate: 0.0001,
    filters: solFilters,
    capital: 50,
    riskState: { ...breakoutRisk, now: overrides.configs?.breakout.timeframe === '1d' ? CLOSE_1D : CLOSE_4H },
    configs: { grid: defaultGridConfig, breakout: defaultBreakoutConfig, risk: defaultRiskConfig },
    ...overrides,
  };
}

const shortCandles4h = () => breakoutCandles('4h', { open: 99, high: 100, low: 98, close: 98.5 });

describe('advise: breakout', () => {
  it('breakout archivado (enabled false, TB-34): none/breakout_archived con motivo, sin plan, aunque haya ruptura', () => {
    const configs = { grid: defaultGridConfig, breakout: { ...defaultBreakoutConfig, enabled: false }, risk: defaultRiskConfig };
    expect(advise(breakoutInput({ configs }))).toEqual({ kind: 'none', code: 'breakout_archived', reason: BREAKOUT_ARCHIVED_REASON });
  });

  it('largo: señal con plan kind breakout, límite al cierre y resumen single con el régimen de la tendencia diaria (aunque el 4h sea dudoso)', () => {
    const advice = advise(breakoutInput());
    expect(advice.kind).toBe('signal');
    if (advice.kind !== 'signal') return;
    expect(advice.plan).toMatchObject({ kind: 'breakout', symbol: 'SOLUSDT', side: 'long', timeframe: '4h', stopPrice: 97.5, takeProfitPrice: 109.5 });
    expect(advice.plan.entry.price).toBe(101.5);
    expect(advice.summary).toMatchObject({ strategy: 'single', hasStop: true, regime: 'tendencia_alcista', capital: 50, fundingRate: 0.0001 });
  });

  it('corto: espejo del largo, con régimen tendencia_bajista', () => {
    const advice = advise(breakoutInput({ candles4h: shortCandles4h(), dailyTrend: 'bajista' }));
    expect(advice.kind).toBe('signal');
    if (advice.kind !== 'signal') return;
    expect(advice.plan).toMatchObject({ kind: 'breakout', side: 'short', stopPrice: 102.5, takeProfitPrice: 90.5 });
    expect(advice.summary.regime).toBe('tendencia_bajista');
  });

  it('el vencimiento sale del cierre de la última vela (4h)', () => {
    const advice = advise(breakoutInput());
    const lastClose = Date.UTC(2024, 0, 1) + 101 * INTERVAL_MS['4h'];
    expect(advice.kind === 'signal' && advice.plan.entry.validUntil).toBe(lastClose + INTERVAL_MS['4h']);
  });

  it('con timeframe 1d usa candles1d (y no candles4h)', () => {
    const configs = { grid: defaultGridConfig, breakout: { ...defaultBreakoutConfig, timeframe: '1d' as const }, risk: defaultRiskConfig };
    const advice = advise(breakoutInput({ configs, candles4h: [] }));
    expect(advice.kind).toBe('signal');
    expect(advice.kind === 'signal' && advice.plan).toMatchObject({ timeframe: '1d' });
    // con 1d vacías no hay setup aunque haya velas de 4h
    expect(advise(breakoutInput({ configs, candles1d: [] }))).toEqual({ kind: 'none', code: 'insufficient_candles' });
  });

  it('no_setup: pocas velas, tendencia ninguna, sin ruptura y ruptura contra la tendencia', () => {
    expect(advise(breakoutInput({ candles4h: breakoutCandles('4h').slice(-50) }))).toEqual({ kind: 'none', code: 'insufficient_candles' });
    expect(advise(breakoutInput({ dailyTrend: 'ninguna' }))).toEqual({ kind: 'none', code: 'no_daily_trend' });
    expect(advise(breakoutInput({ candles4h: breakoutCandles('4h', { close: 100.5, high: 101, low: 100 }) }))).toEqual({ kind: 'none', code: 'no_breakout' });
    expect(advise(breakoutInput({ dailyTrend: 'bajista' }))).toEqual({ kind: 'none', code: 'no_breakout' });
  });

  it('sin_datos en la tendencia diaria: none/daily_trend_no_data con motivo', () => {
    const advice = advise(breakoutInput({ dailyTrend: 'sin_datos' }));
    expect(advice).toMatchObject({ kind: 'none', code: 'daily_trend_no_data' });
    expect(advice.kind === 'none' && advice.reason).toMatch(/tendencia diaria/);
  });

  it('rechazos de la estrategia con prefijo breakout: velas inválidas, config incoherente y tamaño de posición', () => {
    const nan = breakoutCandles('4h').map((c, i, all) => (i === all.length - 1 ? { ...c, close: Number.NaN } : c));
    expect(advise(breakoutInput({ candles4h: nan }))).toMatchObject({ kind: 'strategy_rejected', code: 'breakout:invalid_candles' });
    const configs = { grid: defaultGridConfig, breakout: { ...defaultBreakoutConfig, rewardRiskTarget: 1.5 }, risk: defaultRiskConfig };
    expect(advise(breakoutInput({ configs }))).toMatchObject({ kind: 'strategy_rejected', code: 'breakout:invalid_config' });
    const small = advise(breakoutInput({ capital: 5 }));
    expect(small).toMatchObject({ kind: 'strategy_rejected' });
    expect(small.kind === 'strategy_rejected' && small.code.startsWith('breakout:')).toBe(true);
    expect(small.kind === 'strategy_rejected' && small.reason.length).toBeGreaterThan(10);
  });

  it('rechazos de risk/ con prefijo risk: y pausa solo con stage_drawdown', () => {
    expect(advise(breakoutInput({ riskState: { ...breakoutRisk, openBots: 1 } }))).toMatchObject({ kind: 'risk_rejected', code: 'risk:max_open_bots' });
    const drawdown = advise(breakoutInput({ riskState: { ...breakoutRisk, currentCapital: 50 * (1 - defaultRiskConfig.stageDrawdownPause) } }));
    expect(drawdown).toMatchObject({ kind: 'risk_rejected', code: 'risk:stage_drawdown', pause: true });
    expect(advise(breakoutInput({ riskState: { ...breakoutRisk, paused: true } }))).not.toHaveProperty('pause');
  });

  it('rechaza por risk/ con la comisión maker de grid: costos que se comen la ganancia esperada (cost_to_profit)', () => {
    const configs = { grid: { ...defaultGridConfig, makerFeeRate: 0.01 }, breakout: defaultBreakoutConfig, risk: { ...defaultRiskConfig, takerFeeRate: 0.01 } };
    expect(advise(breakoutInput({ configs }))).toMatchObject({ kind: 'risk_rejected', code: 'risk:cost_to_profit' });
  });

  it('es pura: no muta la entrada y la misma entrada da el mismo resultado', () => {
    const input = breakoutInput();
    const snapshot = structuredClone(input);
    const first = advise(input);
    expect(input).toEqual(snapshot);
    expect(advise(input)).toEqual(first);
  });

  it('los planes de Grid y DCA llevan su kind y siguen siendo los de siempre', () => {
    const grid = advise(gridInput());
    expect(grid.kind === 'signal' && grid.plan).toMatchObject({ kind: 'grid', lowerPrice: 148, upperPrice: 152 });
    const dca = advise(dcaInput('long'));
    expect(dca.kind === 'signal' && dca.plan).toMatchObject({ kind: 'dca', side: 'long' });
  });
});

// --- Breakout: casos extra del tester (TB-33, parte 2) ---

describe('advise: breakout (casos extra)', () => {
  it('decidedAt es el cierre de la última vela cerrada (4h): apertura + 4h, nunca la vela en curso', () => {
    const advice = advise(breakoutInput());
    // la última vela abre el día 1 + 100 × 4h; cierra 4h después
    const expected = Date.UTC(2024, 0, 1) + 101 * INTERVAL_MS['4h'];
    expect(advice.kind === 'signal' && advice.plan.decidedAt).toBe(expected);
  });

  it('decidedAt con timeframe 1d es apertura de la última vela diaria + 1 día, y validUntil suma las velas de vigencia en días', () => {
    const configs = { grid: defaultGridConfig, breakout: { ...defaultBreakoutConfig, timeframe: '1d' as const }, risk: defaultRiskConfig };
    const advice = advise(breakoutInput({ configs }));
    const expected = Date.UTC(2024, 0, 1) + 101 * 86_400_000;
    expect(advice.kind === 'signal' && advice.plan.decidedAt).toBe(expected);
    expect(advice.kind === 'signal' && advice.plan.entry.validUntil).toBe(expected + defaultBreakoutConfig.entryValidityCandles * 86_400_000);
  });

  it('rechaza velas con un hueco en la serie (no se adivina T): breakout:invalid_candles', () => {
    const candles = breakoutCandles('4h');
    const first = candles[0]!;
    candles.unshift({ ...first, openTime: first.openTime - INTERVAL_MS['4h'], closeTime: first.closeTime - INTERVAL_MS['4h'] });
    candles.splice(50, 1); // sigue habiendo suficientes velas, pero con un hueco
    expect(advise(breakoutInput({ candles4h: candles }))).toMatchObject({ kind: 'strategy_rejected', code: 'breakout:invalid_candles' });
  });

  it('la comisión maker de grid cuenta por sí sola: con maker alto y taker por defecto rechaza; con la maker por defecto, no', () => {
    const base = { breakout: defaultBreakoutConfig, risk: defaultRiskConfig };
    expect(advise(breakoutInput({ configs: { ...base, grid: { ...defaultGridConfig, makerFeeRate: 0.05 } } }))).toMatchObject({ kind: 'risk_rejected', code: 'risk:cost_to_profit' });
    expect(advise(breakoutInput({ configs: { ...base, grid: defaultGridConfig } })).kind).toBe('signal');
  });

  it('con la bot en pausa rechaza con risk:paused y sin la marca pause', () => {
    const advice = advise(breakoutInput({ riskState: { ...breakoutRisk, stageStartCapital: 50, currentCapital: 50, paused: true } }));
    expect(advice).toMatchObject({ kind: 'risk_rejected', code: 'risk:paused' });
    expect(advice).not.toHaveProperty('pause');
  });

  it('sin_datos no llama al plan aunque las velas sean inválidas', () => {
    const nan = breakoutCandles('4h').map((c, i, all) => (i === all.length - 1 ? { ...c, close: Number.NaN } : c));
    expect(advise(breakoutInput({ dailyTrend: 'sin_datos', candles4h: nan }))).toMatchObject({ kind: 'none', code: 'daily_trend_no_data' });
  });

  it('T en el medio de la última vela de 4h (la vela está en curso): breakout:invalid_candles', () => {
    const riskState = { ...breakoutRisk, now: CLOSE_4H - 3 * INTERVAL_MS['1h'] };
    expect(advise(breakoutInput({ riskState }))).toMatchObject({ kind: 'strategy_rejected', code: 'breakout:invalid_candles' });
  });

  it('T que no es una fecha válida (NaN): risk:invalid_input, no breakout:invalid_candles', () => {
    const riskState = { ...breakoutRisk, now: Number.NaN };
    expect(advise(breakoutInput({ riskState }))).toMatchObject({ kind: 'risk_rejected', code: 'risk:invalid_input' });
  });

  it.each([
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['Date inválida', new Date('no es fecha')],
  ])('T = %s: risk:invalid_input', (_name, now) => {
    const advice = advise(breakoutInput({ riskState: { ...breakoutRisk, now } }));
    expect(advice).toMatchObject({ kind: 'risk_rejected', code: 'risk:invalid_input' });
    expect(advice).not.toHaveProperty('plan');
  });

  it('T mucho después del cierre de la última vela (velas viejas): breakout:invalid_candles', () => {
    const riskState = { ...breakoutRisk, now: CLOSE_4H + 3 * 86_400_000 };
    expect(advise(breakoutInput({ riskState }))).toMatchObject({ kind: 'strategy_rejected', code: 'breakout:invalid_candles' });
  });

  describe('borde de T (now) respecto del cierre de la última vela', () => {
    const configs1d = { grid: defaultGridConfig, breakout: { ...defaultBreakoutConfig, timeframe: '1d' as const }, risk: defaultRiskConfig };
    const cases = [
      { name: '4h', close: CLOSE_4H, ms: INTERVAL_MS['4h'], configs: undefined },
      { name: '1d', close: CLOSE_1D, ms: INTERVAL_MS['1d'], configs: configs1d },
    ];

    for (const { name, close, ms, configs } of cases) {
      const input = (now: Date | number) => breakoutInput({ ...(configs ? { configs } : {}), riskState: { ...breakoutRisk, now } });

      it(`${name}: now exactamente igual al cierre da señal`, () => {
        expect(advise(input(close)).kind).toBe('signal');
      });

      it(`${name}: now 1 ms antes del cierre da breakout:invalid_candles`, () => {
        expect(advise(input(close - 1))).toMatchObject({ kind: 'strategy_rejected', code: 'breakout:invalid_candles' });
      });

      it(`${name}: now una vela entera después del cierre da breakout:invalid_candles`, () => {
        expect(advise(input(close + ms))).toMatchObject({ kind: 'strategy_rejected', code: 'breakout:invalid_candles' });
      });

      it(`${name}: now como Date y como number dan lo mismo`, () => {
        const asNumber = advise(input(close));
        expect(advise(input(new Date(close)))).toEqual(asNumber);
        expect(asNumber.kind).toBe('signal');
        expect(advise(input(new Date(close - 1)))).toEqual(advise(input(close - 1)));
      });
    }
  });
});
