// Tests de `reconcile` ante un cambio de estado en una clave ya registrada (QA TB-35, B1): el recálculo da otro `status` o lado, o una
// operación para una clave que no estaba aprobada. Todo se loguea como divergencia; no se reemplaza, no se vuelve a anunciar y no se
// cuelgan resultados ni avisos de una clave que no estaba `approved`.
import { describe, expect, it } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import { defaultTrendConfig } from '../config/trend.js';
import { HOUR_MS, T0, cycleBars, fastRegimeConfig, rawFrom1h, type Cycle } from '../../tests/helpers/backtest-scenarios.js';
import type { RawSymbolData } from '../backtest/assemble.js';
import { reconcile, signalKeyId, type Effects, type RecordedSignal } from './reconcile.js';
import { replayRun, type PaperRun } from './replay.js';

const SYMBOL = 'SOLUSDT';
const DAY_MS = 24 * HOUR_MS;
const CYCLE: Cycle = { trend: 289, pullback: 6, after: 'tp' };
const SIGNAL_T = T0 + 296 * HOUR_MS;
const config = { lateAfterMs: 120_000 };
const run: PaperRun = {
  startedAt: T0,
  symbols: [SYMBOL],
  strategies: ['dca'],
  configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig },
  costs: { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 },
  account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
  regimeConfig: fastRegimeConfig,
  trendConfig: defaultTrendConfig,
};
const full = rawFrom1h(SYMBOL, cycleBars([CYCLE]));

function rawAt(T: number, drop4hAtT = false): Record<string, RawSymbolData> {
  return {
    [SYMBOL]: {
      ...full,
      candles1h: full.candles1h.filter((c) => c.openTime + HOUR_MS <= T),
      candles4h: full.candles4h.filter((c) => c.openTime + 4 * HOUR_MS <= (drop4hAtT ? T - 1 : T)),
      candles1d: full.candles1d.filter((c) => c.openTime + DAY_MS <= T),
    },
  };
}

/** Lo que quedaría registrado tras aplicar los efectos (como `applyEffects` del runner). */
function recordedFrom(effects: Effects): RecordedSignal[] {
  return effects.newSignals.map(({ key, status, side }) => ({ ...key, status, side, closeAlerted: false, hasOutcome: false }));
}

describe('cambio de estado en una clave registrada', () => {
  it('caso 1: la 4h llega tarde y el primer aviso fue otro estado: el recálculo no anuncia nada nuevo y marca la divergencia', () => {
    const first = reconcile(replayRun(rawAt(SIGNAL_T, true), run, SIGNAL_T), { signals: [] }, SIGNAL_T, config);
    const atSignal = first.newSignals.find((s) => s.key.decidedAt === SIGNAL_T);
    expect(atSignal?.status).not.toBe('approved');
    const recorded = recordedFrom(first);
    const second = reconcile(replayRun(rawAt(SIGNAL_T), run, SIGNAL_T), { signals: recorded }, SIGNAL_T, config);
    expect(second.newSignals.filter((s) => s.notify)).toEqual([]);
    expect(second.divergences).toEqual([
      {
        key: { symbol: SYMBOL, strategy: 'dca', decidedAt: SIGNAL_T },
        recorded: { status: atSignal?.status, side: atSignal?.side },
        current: { status: 'approved', side: 'long' },
      },
    ]);
  });

  it('caso 2: una señal anunciada como aprobada que el recálculo da como rechazada es divergencia (con el estado de cada lado)', () => {
    const approved = replayRun(rawAt(SIGNAL_T), run, SIGNAL_T);
    const recorded = recordedFrom(reconcile(approved, { signals: [] }, SIGNAL_T, config));
    const rejectedNow = {
      ...approved,
      advice: approved.advice.map((item) =>
        item.advice.kind === 'signal'
          ? { ...item, advice: { kind: 'risk_rejected' as const, code: 'risk:max_open_bots' as const, reason: 'Ya hay un bot abierto.' } }
          : item,
      ),
    };
    const effects = reconcile(rejectedNow, { signals: recorded }, SIGNAL_T, config);
    expect(effects.newSignals).toEqual([]);
    expect(effects.divergences).toEqual([
      {
        key: { symbol: SYMBOL, strategy: 'dca', decidedAt: SIGNAL_T },
        recorded: { status: 'approved', side: 'long' },
        current: { status: 'risk_rejected', side: null },
      },
    ]);
  });

  it('un cambio de lado con el mismo estado es divergencia', () => {
    const snapshot = replayRun(rawAt(SIGNAL_T), run, SIGNAL_T);
    const recorded = recordedFrom(reconcile(snapshot, { signals: [] }, SIGNAL_T, config)).map((s) =>
      s.decidedAt === SIGNAL_T ? { ...s, side: 'short' as const } : s,
    );
    const effects = reconcile(snapshot, { signals: recorded }, SIGNAL_T, config);
    expect(effects.divergences.map((d) => [d.recorded.side, d.current?.side])).toEqual([['short', 'long']]);
  });

  it('no asigna resultado ni aviso de cierre a una clave registrada que no era approved, y lo marca como divergencia', () => {
    const end = T0 + 310 * HOUR_MS;
    const snapshot = replayRun(rawAt(end), run, end);
    expect(snapshot.trades.length).toBeGreaterThan(0);
    const recorded = recordedFrom(reconcile(snapshot, { signals: [] }, end, config)).map((s) =>
      s.decidedAt === SIGNAL_T ? { ...s, status: 'skipped_gap' as const, side: null } : s,
    );
    const effects = reconcile(snapshot, { signals: recorded }, end, config);
    expect(effects.newOutcomes).toEqual([]);
    expect(effects.closeAlerts).toEqual([]);
    expect(effects.divergences).toHaveLength(1);
    expect(effects.divergences[0]?.recorded.status).toBe('skipped_gap');
  });

  it('con lo registrado igual al recálculo no hay divergencias ni efectos', () => {
    const end = T0 + 310 * HOUR_MS;
    const snapshot = replayRun(rawAt(end), run, end);
    const first = reconcile(snapshot, { signals: [] }, end, config);
    const recorded = recordedFrom(first).map((s) => ({ ...s, hasOutcome: first.newOutcomes.some((o) => signalKeyId(o.key) === signalKeyId(s)) }));
    const again = reconcile(snapshot, { signals: recorded }, end, config);
    expect(again).toEqual({ newSignals: [], newOutcomes: [], closeAlerts: [], divergences: [] });
  });
});
