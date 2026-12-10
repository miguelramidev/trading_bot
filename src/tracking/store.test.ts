// Tests de store con PGlite: una sola corrida abierta, hash cambiado, duplicados idempotentes,
// "nada que guardar = sin transacción", decisiones por update_id y marcas de envío.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../../tests/helpers/db.js';
import {
  closeRun,
  listPendingNotifications,
  loadRecorded,
  listPendingCloseAlerts,
  listPendingOutcomes,
  markCloseAlertSent,
  markNotified,
  markNotifyError,
  markOutcomeNotified,
  markOutcomeNotifyError,
  openOrResumeRun,
  recordCloseEffects,
  recordDecision,
  type NewOutcome,
  type NewSignal,
  type StoreDeps,
} from './store.js';

let t: TestDb;
let deps: StoreDeps;
const START = new Date('2026-01-01T00:00:00Z');
const T1 = new Date('2026-01-01T01:00:00Z');
const T2 = new Date('2026-01-01T02:00:00Z');

beforeAll(async () => {
  t = await createTestDb();
  deps = { db: t.db, run: (op) => op() };
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await t.client.exec('TRUNCATE runs, signals, decisions, outcomes RESTART IDENTITY CASCADE');
});
afterEach(() => {
  vi.restoreAllMocks();
});

const runInput = { mode: 'paper', configHash: 'h1', config: { capital: 50 }, startedAt: START } as const;

async function newRunId(): Promise<number> {
  const result = await openOrResumeRun(deps, runInput);
  return result.run.id;
}

function approved(decidedAt: Date, symbol = 'SOLUSDT'): NewSignal {
  return { symbol, strategy: 'dca', decidedAt, status: 'approved', regime: 'tendencia_alcista', dailyTrend: 'alcista', decisionPrice: 150 };
}

function rejected(decidedAt: Date): NewSignal {
  return {
    ...approved(decidedAt, 'XRPUSDT'),
    status: 'risk_rejected',
    rejectCode: 'risk:max_open_bots',
    rejectReason: 'Ya hay un bot abierto',
  };
}

function closed(decidedAt: Date, symbol = 'SOLUSDT'): NewOutcome {
  return {
    signal: { symbol, strategy: 'dca', decidedAt },
    status: 'closed',
    source: 'simulated',
    openedAt: decidedAt,
    entryPrice: 150.1,
    closedAt: T2,
    exitReason: 'take_profit',
    exitPrice: 152,
    netPnlUsdt: 0.2,
    grossPnlUsdt: 0.25,
    feesUsdt: 0.03,
    fundingUsdt: 0.02,
    riskUsdt: 1,
    capitalAtOpen: 50,
  };
}

describe('openOrResumeRun', () => {
  it('abre la corrida si no hay ninguna', async () => {
    const result = await openOrResumeRun(deps, runInput);
    expect(result.kind).toBe('opened');
    expect(result.run.endedAt).toBeNull();
  });

  it('retoma la abierta con el mismo hash, sin crear otra', async () => {
    const first = await openOrResumeRun(deps, runInput);
    const second = await openOrResumeRun(deps, runInput);
    expect(second.kind).toBe('resumed');
    expect(second.run.id).toBe(first.run.id);
  });

  it('con otro hash devuelve config_changed y no escribe', async () => {
    const first = await openOrResumeRun(deps, runInput);
    const second = await openOrResumeRun(deps, { ...runInput, configHash: 'h2' });
    expect(second.kind).toBe('config_changed');
    expect(second.run.id).toBe(first.run.id);
    expect(second.run.configHash).toBe('h1');
    expect(await t.client.query('select id from runs')).toHaveProperty('rows.length', 1);
  });

  it('deja una sola abierta por modo; paper y live conviven', async () => {
    await openOrResumeRun(deps, runInput);
    await openOrResumeRun(deps, { ...runInput, configHash: 'h2' });
    const live = await openOrResumeRun(deps, { ...runInput, mode: 'live' });
    expect(live.kind).toBe('opened');
    const open = await t.client.query('select mode from runs where ended_at is null order by mode');
    expect(open.rows).toEqual([{ mode: 'live' }, { mode: 'paper' }]);
  });

  it('dos aperturas simultáneas dan una sola corrida', async () => {
    const results = await Promise.all([openOrResumeRun(deps, runInput), openOrResumeRun(deps, runInput)]);
    expect(new Set(results.map((r) => r.run.id)).size).toBe(1);
  });

  it('cerrada la corrida, abre otra', async () => {
    const id = await newRunId();
    expect(await closeRun(deps, id, T1)).toBe(true);
    expect(await closeRun(deps, id, T2)).toBe(false);
    const next = await openOrResumeRun(deps, { ...runInput, configHash: 'h2' });
    expect(next.kind).toBe('opened');
    expect(next.run.id).not.toBe(id);
  });
});

describe('recordCloseEffects', () => {
  it('inserta señales, resultados y marcas y devuelve lo insertado', async () => {
    const runId = await newRunId();
    await recordCloseEffects(deps, runId, { signals: [approved(T1)], outcomes: [], closeAlerts: [] });
    const applied = await recordCloseEffects(deps, runId, {
      signals: [approved(T2), rejected(T2)],
      outcomes: [closed(T1)],
      closeAlerts: [{ signal: { symbol: 'SOLUSDT', strategy: 'dca', decidedAt: T1 }, at: T2 }],
    });
    expect(applied.signals.map((s) => s.symbol).sort()).toEqual(['SOLUSDT', 'XRPUSDT']);
    expect(applied.outcomes).toHaveLength(1);
    expect(applied.closeAlerts.map((s) => s.symbol)).toEqual(['SOLUSDT']);
    expect(applied.closeAlerts[0]?.closeAlertAt).toEqual(T2);
  });

  it('resuelve un resultado de una señal insertada en el mismo cierre', async () => {
    const runId = await newRunId();
    const applied = await recordCloseEffects(deps, runId, { signals: [approved(T1)], outcomes: [closed(T1)], closeAlerts: [] });
    expect(applied.outcomes[0]?.signalId).toBe(applied.signals[0]?.id);
  });

  it('un duplicado no devuelve nada ni cambia lo registrado', async () => {
    const runId = await newRunId();
    const effects = {
      signals: [approved(T1)],
      outcomes: [closed(T1)],
      closeAlerts: [{ signal: approved(T1), at: T2 }],
    };
    const first = await recordCloseEffects(deps, runId, effects);
    expect(first.signals).toHaveLength(1);
    expect(first.closeAlerts).toHaveLength(1);

    const again = await recordCloseEffects(deps, runId, {
      ...effects,
      closeAlerts: [{ signal: approved(T1), at: new Date('2026-01-02T00:00:00Z') }],
    });
    expect(again).toEqual({ signals: [], outcomes: [], closeAlerts: [] });
    const recorded = await loadRecorded(deps, runId);
    expect(recorded.signals).toHaveLength(1);
    expect(recorded.signals[0]?.closeAlertAt).toEqual(T2);
  });

  it('sin nada que guardar no abre transacción', async () => {
    const runId = await newRunId();
    const transaction = vi.spyOn(t.db, 'transaction');
    const applied = await recordCloseEffects(deps, runId, { signals: [], outcomes: [], closeAlerts: [] });
    expect(applied).toEqual({ signals: [], outcomes: [], closeAlerts: [] });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('con efectos abre una sola transacción', async () => {
    const runId = await newRunId();
    const transaction = vi.spyOn(t.db, 'transaction');
    await recordCloseEffects(deps, runId, { signals: [approved(T1), rejected(T1)], outcomes: [], closeAlerts: [] });
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('una señal inexistente revierte todo el cierre', async () => {
    const runId = await newRunId();
    await expect(
      recordCloseEffects(deps, runId, { signals: [approved(T1)], outcomes: [closed(T2)], closeAlerts: [] }),
    ).rejects.toThrow(/Señal inexistente/);
    expect((await loadRecorded(deps, runId)).signals).toHaveLength(0);
  });
});

describe('loadRecorded', () => {
  it('trae señales, decisiones y resultados de la corrida, y solo de ella', async () => {
    const runId = await newRunId();
    const applied = await recordCloseEffects(deps, runId, { signals: [approved(T1)], outcomes: [closed(T1)], closeAlerts: [] });
    const signalId = applied.signals[0]!.id;
    await recordDecision(deps, { signalId, kind: 'taken', markedAt: T2, telegramUpdateId: 1 });

    await closeRun(deps, runId, T2);
    const other = await openOrResumeRun(deps, { ...runInput, configHash: 'h2' });
    await recordCloseEffects(deps, other.run.id, { signals: [approved(T1)], outcomes: [], closeAlerts: [] });

    const recorded = await loadRecorded(deps, runId);
    expect(recorded.signals.map((s) => s.id)).toEqual([signalId]);
    expect(recorded.decisions).toHaveLength(1);
    expect(recorded.outcomes.map((o) => o.signalId)).toEqual([signalId]);
  });
});

describe('recordDecision', () => {
  it('un update repetido no escribe y lo dice', async () => {
    const runId = await newRunId();
    const { signals: [signal] } = await recordCloseEffects(deps, runId, { signals: [approved(T1)], outcomes: [], closeAlerts: [] });
    const decision = { signalId: signal!.id, kind: 'taken', markedAt: T2, telegramUpdateId: 77 };
    expect((await recordDecision(deps, decision)).inserted).toBe(true);
    expect(await recordDecision(deps, { ...decision, kind: 'ignored' })).toEqual({ inserted: false });
    expect((await loadRecorded(deps, runId)).decisions.map((d) => d.kind)).toEqual(['taken']);
  });

  it('guarda el precio declarado y las marcas quedan en orden: la última es la vigente', async () => {
    const runId = await newRunId();
    const { signals: [signal] } = await recordCloseEffects(deps, runId, { signals: [approved(T1)], outcomes: [], closeAlerts: [] });
    const signalId = signal!.id;
    await recordDecision(deps, { signalId, kind: 'taken', markedAt: T1, telegramUpdateId: 1 });
    await recordDecision(deps, { signalId, kind: 'ignored', markedAt: T2, telegramUpdateId: 2 });
    await recordDecision(deps, { signalId, kind: 'entry_price', declaredPrice: 151.2, markedAt: T2, telegramUpdateId: 3 });
    const { decisions } = await loadRecorded(deps, runId);
    expect(decisions.map((d) => d.kind)).toEqual(['taken', 'ignored', 'entry_price']);
    expect(decisions[2]?.declaredPrice).toBe(151.2);
  });
});

describe('envíos', () => {
  it('lista las aprobadas sin enviar, marca el envío y deja de listarlas', async () => {
    const runId = await newRunId();
    const { signals: inserted } = await recordCloseEffects(deps, runId, {
      signals: [approved(T2), approved(T1, 'BNBUSDT'), rejected(T1)],
      outcomes: [],
      closeAlerts: [],
    });
    const pending = await listPendingNotifications(deps, runId);
    expect(pending.map((s) => s.symbol)).toEqual(['BNBUSDT', 'SOLUSDT']);

    const first = inserted.find((s) => s.symbol === 'BNBUSDT')!;
    await markNotifyError(deps, first.id, 'timeout');
    expect((await loadRecorded(deps, runId)).signals.find((s) => s.id === first.id)?.notifyError).toBe('timeout');

    await markNotified(deps, first.id, { at: T2, telegramMessageId: 900 });
    const sent = (await loadRecorded(deps, runId)).signals.find((s) => s.id === first.id)!;
    expect(sent).toMatchObject({ notifiedAt: T2, telegramMessageId: 900, notifyError: null });
    expect((await listPendingNotifications(deps, runId)).map((s) => s.symbol)).toEqual(['SOLUSDT']);
  });
});

describe('lote real y no-pisar', () => {
  it('guarda un lote que mezcla aprobada, rechazadas y hueco sin código ni régimen', async () => {
    const runId = await newRunId();
    const gap: NewSignal = { ...approved(T1, 'NEARUSDT'), status: 'skipped_gap', regime: null, dailyTrend: 'ninguna' };
    const strategyRejected: NewSignal = {
      ...approved(T1, 'BNBUSDT'),
      status: 'strategy_rejected',
      rejectCode: 'dca:stop_too_close',
      rejectReason: 'Stop demasiado cerca',
      regime: 'lateral',
      dailyTrend: 'bajista',
    };
    const applied = await recordCloseEffects(deps, runId, {
      signals: [approved(T1), rejected(T1), gap, strategyRejected],
      outcomes: [],
      closeAlerts: [],
    });
    expect(applied.signals).toHaveLength(4);
    const byStatus = Object.fromEntries(applied.signals.map((s) => [s.status, s]));
    expect(byStatus.skipped_gap).toMatchObject({ regime: null, rejectCode: null, rejectReason: null });
    expect(byStatus.risk_rejected).toMatchObject({ rejectCode: 'risk:max_open_bots' });
  });

  it('markNotified no pisa un envío anterior y dice si marcó', async () => {
    const runId = await newRunId();
    const { signals: [signal] } = await recordCloseEffects(deps, runId, { signals: [approved(T1)], outcomes: [], closeAlerts: [] });
    const id = signal!.id;
    expect(await markNotified(deps, id, { at: T1, telegramMessageId: 1 })).toBe(true);
    expect(await markNotified(deps, id, { at: T2, telegramMessageId: 2 })).toBe(false);
    await markNotifyError(deps, id, 'tarde');
    expect((await loadRecorded(deps, runId)).signals[0]).toMatchObject({ notifiedAt: T1, telegramMessageId: 1, notifyError: null });
  });
});

describe('aviso de cierre y de resultado: decidido contra enviado', () => {
  it('el aviso de cierre queda pendiente hasta marcar su envío, una sola vez', async () => {
    const runId = await newRunId();
    const { signals: [signal] } = await recordCloseEffects(deps, runId, {
      signals: [approved(T1)],
      outcomes: [],
      closeAlerts: [{ signal: approved(T1), at: T2 }],
    });
    expect((await listPendingCloseAlerts(deps, runId)).map((s) => s.id)).toEqual([signal!.id]);
    expect(await markCloseAlertSent(deps, signal!.id, T2)).toBe(true);
    expect(await markCloseAlertSent(deps, signal!.id, T1)).toBe(false);
    expect(await listPendingCloseAlerts(deps, runId)).toEqual([]);
    expect((await loadRecorded(deps, runId)).signals[0]?.closeAlertSentAt).toEqual(T2);
  });

  it('una señal sin aviso de cierre decidido no está pendiente', async () => {
    const runId = await newRunId();
    await recordCloseEffects(deps, runId, { signals: [approved(T1)], outcomes: [], closeAlerts: [] });
    expect(await listPendingCloseAlerts(deps, runId)).toEqual([]);
  });

  it('el resultado queda pendiente hasta marcar su envío; el error se anota y se limpia', async () => {
    const runId = await newRunId();
    const { signals: [signal] } = await recordCloseEffects(deps, runId, {
      signals: [approved(T1)],
      outcomes: [closed(T1)],
      closeAlerts: [],
    });
    const id = signal!.id;
    const pending = await listPendingOutcomes(deps, runId);
    expect(pending.map((p) => [p.outcome.signalId, p.signal.id])).toEqual([[id, id]]);

    await markOutcomeNotifyError(deps, id, 'timeout');
    expect((await loadRecorded(deps, runId)).outcomes[0]?.notifyError).toBe('timeout');
    expect(await markOutcomeNotified(deps, id, T2)).toBe(true);
    expect(await markOutcomeNotified(deps, id, T1)).toBe(false);
    await markOutcomeNotifyError(deps, id, 'tarde');
    expect((await loadRecorded(deps, runId)).outcomes[0]).toMatchObject({ notifiedAt: T2, notifyError: null });
    expect(await listPendingOutcomes(deps, runId)).toEqual([]);
  });

  it('un resultado not_opened se guarda sin precios ni montos', async () => {
    const runId = await newRunId();
    await recordCloseEffects(deps, runId, {
      signals: [approved(T1)],
      outcomes: [{ signal: { symbol: 'SOLUSDT', strategy: 'dca', decidedAt: T1 }, status: 'not_opened', source: 'simulated' }],
      closeAlerts: [],
    });
    expect((await loadRecorded(deps, runId)).outcomes[0]).toMatchObject({ status: 'not_opened', netPnlUsdt: null });
  });
});
