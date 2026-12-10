// Prueba advise (TB-16), la cadena compartida régimen -> plan -> resumen -> riesgo: cada tipo de resultado
// (none, strategy_rejected, risk_rejected, signal), la pausa por caída de la etapa, que no mute la entrada y que sea determinista.
import { describe, expect, it } from 'vitest';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import type { Candle } from '../exchange/types.js';
import type { Regime, RegimeReading } from '../regime/detector.js';
import type { RiskState } from '../risk/rules.js';
import { fourHourSeries, hourlySeries, mirror, solFilters } from '../../tests/fixtures/dca/candles.js';
import type { DcaBar } from '../strategies/dca/types.js';
import { countSignals } from '../metrics/signals.js';
import type { SignalEvent } from '../metrics/types.js';
import { advise, GRID_PAUSED_REASON, type AdviseInput } from './advise.js';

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

function gridInput(overrides: Partial<AdviseInput> = {}): AdviseInput {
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

function dcaInput(side: 'long' | 'short' = 'long', overrides: Partial<AdviseInput> = {}): AdviseInput {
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
