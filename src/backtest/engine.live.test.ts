// Prueba las opciones `live` del motor (TB-35): apagadas no cambian nada (mismo resultado que antes, sin la clave `live`); encendidas,
// guardan cada plan y su motivo, dejan lo abierto sin cerrar y devuelven los cierres y entradas programados.
import { describe, expect, it } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import { HOUR_MS, T0, cycleBars, symbolDataFrom1h, waveAfter, type Bar, type Cycle } from '../../tests/helpers/backtest-scenarios.js';
import { runBacktest, type RunSpec } from './engine.js';

const SYMBOL = 'SOLUSDT';
const FIRST: Cycle = { trend: 289, pullback: 6, after: 'tp' };
const SIGNAL_T = T0 + 296 * HOUR_MS;

function specFor(bars: readonly Bar[], over: Partial<RunSpec> = {}): RunSpec {
  const last = bars[bars.length - 1];
  if (last === undefined) throw new Error('sin velas');
  return {
    period: { from: T0, to: last.openTime + HOUR_MS },
    strategies: ['dca'],
    symbols: [SYMBOL],
    configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig },
    costs: { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 },
    capitalMode: 'fixed',
    account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
    ...over,
  };
}

const run = (bars: readonly Bar[], over: Partial<RunSpec> = {}) => runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) }, specFor(bars, over));

const ignoreEntryPrice = <T extends object>(trade: T): T & { entryPrice: undefined; decidedAt: undefined } => ({ ...trade, entryPrice: undefined, decidedAt: undefined });

describe('sin las opciones live', () => {
  const bars = cycleBars([FIRST]);
  const base = run(bars);

  it('no agrega la clave `live` ni `entryPrice` en las operaciones', () => {
    expect('live' in base).toBe(false);
    expect(base.trades.every((t) => !('entryPrice' in t))).toBe(true);
  });

  it('con las opciones encendidas el resultado es el mismo salvo `live` y el llenado simulado de cada operación', () => {
    const live = run(bars, { live: { recordAdvice: true, keepOpenAtEnd: true } });
    const { live: state, ...rest } = live;
    expect(state).toBeDefined();
    expect({ ...rest, trades: rest.trades.map(ignoreEntryPrice) }).toEqual({ ...base, trades: base.trades.map(ignoreEntryPrice) });
    expect(rest.trades[0]?.entryPrice).toBeGreaterThan(0);
  });
});

describe('recordAdvice', () => {
  it('guarda la señal aprobada con su plan, resumen, régimen, tendencia diaria y precio de decisión', () => {
    const bars = cycleBars([FIRST]);
    const state = run(bars, { live: { recordAdvice: true } }).live;
    const approved = state?.advice.filter((a) => a.advice.kind === 'signal') ?? [];
    expect(approved).toHaveLength(1);
    const [item] = approved;
    expect(item?.t).toBe(SIGNAL_T);
    expect(item?.symbol).toBe(SYMBOL);
    expect(item?.strategy).toBe('dca');
    expect(item?.regime).toMatch(/^tendencia_/);
    expect(item?.dailyTrend).toBe('alcista');
    const signalBar = bars[295];
    expect(item?.decisionPrice).toBe(signalBar?.close);
    if (item?.advice.kind !== 'signal') throw new Error('se esperaba una señal');
    expect(item.advice.plan.kind).toBe('dca');
    expect(item.advice.summary.maxLossUsdt).toBeGreaterThan(0);
  });

  it('sin la opción no guarda nada', () => {
    expect(run(cycleBars([FIRST]), { live: { keepOpenAtEnd: true } }).live?.advice).toEqual([]);
  });
});

describe('keepOpenAtEnd', () => {
  const open: Cycle = { ...FIRST, after: 'flat' };

  it('la posición queda abierta, con su llenado y su marca a mercado, y no hay operación cerrada', () => {
    const result = run(cycleBars([open]), { live: { keepOpenAtEnd: true } });
    expect(result.trades).toEqual([]);
    expect(result.live?.open).toHaveLength(1);
    const [position] = result.live?.open ?? [];
    expect(position?.position.openedAt).toBe(SIGNAL_T);
    expect(position?.entryPrice).toBeGreaterThan(0);
    expect(position?.capitalAtOpen).toBe(20);
  });

  it('sin la opción la cierra con end_of_data, como siempre', () => {
    const result = run(cycleBars([open]), { live: { recordAdvice: true } });
    expect(result.trades.map((t) => t.exitReason)).toEqual(['end_of_data']);
    expect(result.live?.open).toEqual([]);
  });

  it('devuelve el cierre recomendado programado en el último cierre de 4h', () => {
    const bars = waveAfter(cycleBars([open]), 200);
    const closed = run(bars);
    const decidedAt = closed.trades[0]?.closedAt;
    expect(closed.trades[0]?.exitReason).toBe('close_signal');
    if (decidedAt === undefined) throw new Error('sin operación');
    const cut = bars.filter((b) => b.openTime < decidedAt);
    const result = run(cut, { live: { keepOpenAtEnd: true } });
    expect(result.live?.scheduledCloses).toEqual([{ symbol: SYMBOL, reason: 'close_signal', decidedAt }]);
    expect(result.live?.open).toHaveLength(1);
  });

  it('devuelve la entrada programada de la señal del último cierre', () => {
    const bars = cycleBars([open]).filter((b) => b.openTime < SIGNAL_T);
    const result = run(bars, { live: { keepOpenAtEnd: true } });
    expect(result.live?.scheduledEntries).toHaveLength(1);
    expect(result.live?.scheduledEntries[0]?.decidedAt).toBe(SIGNAL_T);
    expect(result.live?.open).toEqual([]);
    expect(result.dataNotes.entriesDropped).toBe(0);
  });
});
