// Casos de borde de store con PGlite: entry_price sin precio, marcas repetidas, reversión total del cierre,
// orden y reintento de pendientes, aislamiento entre corridas y montos numeric exactos.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../tests/helpers/db.js';
import {
  closeRun,
  listPendingNotifications,
  loadRecorded,
  markNotified,
  markNotifyError,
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
const T3 = new Date('2026-01-01T03:00:00Z');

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

const runInput = { mode: 'paper', configHash: 'h1', config: { capital: 50 }, startedAt: START } as const;
const none = { signals: [], outcomes: [], closeAlerts: [] };

async function newRunId(): Promise<number> {
  return (await openOrResumeRun(deps, runInput)).run.id;
}

function approved(decidedAt: Date, symbol = 'SOLUSDT', extra: Partial<NewSignal> = {}): NewSignal {
  return { symbol, strategy: 'dca', decidedAt, status: 'approved', regime: 'tendencia_alcista', dailyTrend: 'alcista', decisionPrice: 150, ...extra };
}

function closed(decidedAt: Date, symbol = 'SOLUSDT', extra: Partial<Extract<NewOutcome, { status: 'closed' }>> = {}): NewOutcome {
  return {
    signal: { symbol, strategy: 'dca', decidedAt },
    status: 'closed',
    source: 'simulated',
    openedAt: decidedAt,
    entryPrice: 150,
    closedAt: T3,
    exitReason: 'take_profit',
    exitPrice: 152,
    netPnlUsdt: 0.2,
    grossPnlUsdt: 0.25,
    feesUsdt: 0.03,
    fundingUsdt: 0.02,
    riskUsdt: 1,
    capitalAtOpen: 50,
    ...extra,
  };
}

async function oneSignalId(runId: number): Promise<number> {
  const { signals } = await recordCloseEffects(deps, runId, { ...none, signals: [approved(T1)] });
  return signals[0]!.id;
}

describe('runs', () => {
  it('closeRun de una corrida que no existe devuelve false', async () => {
    expect(await closeRun(deps, 9999, T1)).toBe(false);
  });

  it('closeRun no pisa el ended_at de una corrida ya cerrada', async () => {
    const id = await newRunId();
    await closeRun(deps, id, T1);
    await closeRun(deps, id, T2);
    const res = await t.client.query<{ ended_at: Date }>('select ended_at from runs where id = $1', [id]);
    expect(res.rows[0]?.ended_at).toEqual(T1);
  });
});

describe('recordCloseEffects, bordes', () => {
  it('un aviso de cierre repetido en el mismo cierre se devuelve una sola vez y conserva la primera marca', async () => {
    const runId = await newRunId();
    await oneSignalId(runId);
    const key = { symbol: 'SOLUSDT', strategy: 'dca' as const, decidedAt: T1 };
    const applied = await recordCloseEffects(deps, runId, {
      ...none,
      closeAlerts: [
        { signal: key, at: T2 },
        { signal: key, at: T3 },
      ],
    });
    expect(applied.closeAlerts).toHaveLength(1);
    expect((await loadRecorded(deps, runId)).signals[0]?.closeAlertAt).toEqual(T2);
  });

  it('un aviso sobre una señal inexistente revierte las señales y resultados del mismo cierre', async () => {
    const runId = await newRunId();
    await expect(
      recordCloseEffects(deps, runId, {
        signals: [approved(T1)],
        outcomes: [closed(T1)],
        closeAlerts: [{ signal: { symbol: 'XRPUSDT', strategy: 'dca', decidedAt: T1 }, at: T2 }],
      }),
    ).rejects.toThrow(/Señal inexistente/);
    const recorded = await loadRecorded(deps, runId);
    expect(recorded.signals).toHaveLength(0);
    expect(recorded.outcomes).toHaveLength(0);
  });

  it('un resultado que apunta a una señal de otra corrida revierte todo', async () => {
    const first = await newRunId();
    await oneSignalId(first);
    await closeRun(deps, first, T2);
    const second = (await openOrResumeRun(deps, { ...runInput, configHash: 'h2' })).run.id;
    await expect(
      recordCloseEffects(deps, second, { signals: [approved(T2)], outcomes: [closed(T1)], closeAlerts: [] }),
    ).rejects.toThrow(/Señal inexistente/);
    expect((await loadRecorded(deps, second)).signals).toHaveLength(0);
  });

  it('un resultado distinto para una señal que ya tiene uno no lo pisa ni se devuelve', async () => {
    const runId = await newRunId();
    await recordCloseEffects(deps, runId, { signals: [approved(T1)], outcomes: [closed(T1)], closeAlerts: [] });
    const again = await recordCloseEffects(deps, runId, { ...none, outcomes: [closed(T1, 'SOLUSDT', { netPnlUsdt: -5 })] });
    expect(again.outcomes).toEqual([]);
    expect((await loadRecorded(deps, runId)).outcomes[0]?.netPnlUsdt).toBe(0.2);
  });

  it('el mismo cierre que llega con señal nueva y repetida devuelve solo la nueva', async () => {
    const runId = await newRunId();
    await oneSignalId(runId);
    const applied = await recordCloseEffects(deps, runId, { ...none, signals: [approved(T1), approved(T2)] });
    expect(applied.signals.map((s) => s.decidedAt)).toEqual([T2]);
  });

  it('un resultado cerrado sin precio de salida se rechaza y no deja nada a medias', async () => {
    const runId = await newRunId();
    await expect(
      recordCloseEffects(deps, runId, {
        signals: [approved(T1)],
        outcomes: [closed(T1, 'SOLUSDT', { exitPrice: undefined })],
        closeAlerts: [],
      }),
    ).rejects.toThrow();
    expect((await loadRecorded(deps, runId)).signals).toHaveLength(0);
  });
});

describe('recordDecision, bordes', () => {
  it('entry_price sin precio se rechaza y no se guarda', async () => {
    const runId = await newRunId();
    const signalId = await oneSignalId(runId);
    await expect(recordDecision(deps, { signalId, kind: 'entry_price', markedAt: T2, telegramUpdateId: 1 })).rejects.toThrow();
    expect((await loadRecorded(deps, runId)).decisions).toHaveLength(0);
  });

  it('entry_price con precio cero o negativo se rechaza', async () => {
    const runId = await newRunId();
    const signalId = await oneSignalId(runId);
    for (const [i, price] of [0, -1].entries()) {
      await expect(
        recordDecision(deps, { signalId, kind: 'entry_price', declaredPrice: price, markedAt: T2, telegramUpdateId: 10 + i }),
      ).rejects.toThrow();
    }
  });

  it('taken con precio declarado se rechaza', async () => {
    const runId = await newRunId();
    const signalId = await oneSignalId(runId);
    await expect(
      recordDecision(deps, { signalId, kind: 'taken', declaredPrice: 150, markedAt: T2, telegramUpdateId: 1 }),
    ).rejects.toThrow();
  });

  it('una decisión sobre una señal inexistente se rechaza', async () => {
    await expect(recordDecision(deps, { signalId: 424242, kind: 'taken', markedAt: T2, telegramUpdateId: 1 })).rejects.toThrow();
  });

  it('un update_id repetido de otra señal tampoco escribe', async () => {
    const runId = await newRunId();
    const { signals } = await recordCloseEffects(deps, runId, { ...none, signals: [approved(T1), approved(T1, 'BNBUSDT')] });
    await recordDecision(deps, { signalId: signals[0]!.id, kind: 'taken', markedAt: T2, telegramUpdateId: 5 });
    const second = await recordDecision(deps, { signalId: signals[1]!.id, kind: 'taken', markedAt: T2, telegramUpdateId: 5 });
    expect(second).toEqual({ inserted: false });
    expect((await loadRecorded(deps, runId)).decisions).toHaveLength(1);
  });

  it('varias marcas sobre la misma señal salen en orden de registro aunque markedAt vaya al revés', async () => {
    const runId = await newRunId();
    const signalId = await oneSignalId(runId);
    await recordDecision(deps, { signalId, kind: 'taken', markedAt: T3, telegramUpdateId: 1 });
    await recordDecision(deps, { signalId, kind: 'ignored', markedAt: T2, telegramUpdateId: 2 });
    const { decisions } = await loadRecorded(deps, runId);
    expect(decisions.map((d) => d.kind)).toEqual(['taken', 'ignored']);
  });
});

describe('listPendingNotifications, bordes', () => {
  it('las rechazadas y las omitidas por hueco no aparecen', async () => {
    const runId = await newRunId();
    await recordCloseEffects(deps, runId, {
      ...none,
      signals: [
        approved(T1, 'XRPUSDT', { status: 'risk_rejected', rejectCode: 'risk:x', rejectReason: 'm' }),
        approved(T1, 'ADAUSDT', { status: 'strategy_rejected', rejectCode: 'strategy:x', rejectReason: 'm' }),
        approved(T1, 'DOGEUSDT', { status: 'skipped_gap' }),
      ],
    });
    expect(await listPendingNotifications(deps, runId)).toEqual([]);
  });

  it('con un error de envío la señal sigue pendiente y guarda el error; markNotified lo limpia', async () => {
    const runId = await newRunId();
    const signalId = await oneSignalId(runId);
    await markNotifyError(deps, signalId, 'Telegram 502');
    const pending = await listPendingNotifications(deps, runId);
    expect(pending.map((s) => s.id)).toEqual([signalId]);
    expect(pending[0]?.notifyError).toBe('Telegram 502');
    await markNotified(deps, signalId, { at: T2, telegramMessageId: 1 });
    expect(await listPendingNotifications(deps, runId)).toEqual([]);
  });

  it('ordena por cierre y, en empate, por orden de inserción', async () => {
    const runId = await newRunId();
    await recordCloseEffects(deps, runId, {
      ...none,
      signals: [approved(T3, 'AAAUSDT'), approved(T1, 'ZZZUSDT'), approved(T1, 'BBBUSDT'), approved(T2, 'MMMUSDT')],
    });
    const pending = await listPendingNotifications(deps, runId);
    expect(pending.map((s) => s.symbol)).toEqual(['ZZZUSDT', 'BBBUSDT', 'MMMUSDT', 'AAAUSDT']);
  });

  it('no trae pendientes de otra corrida', async () => {
    const first = await newRunId();
    await oneSignalId(first);
    await closeRun(deps, first, T2);
    const second = (await openOrResumeRun(deps, { ...runInput, configHash: 'h2' })).run.id;
    expect(await listPendingNotifications(deps, second)).toEqual([]);
  });
});

describe('aislamiento e integridad', () => {
  it('la misma clave de señal en dos corridas son dos señales y cada loadRecorded ve la suya', async () => {
    const first = await newRunId();
    const a = await oneSignalId(first);
    await closeRun(deps, first, T2);
    const second = (await openOrResumeRun(deps, { ...runInput, configHash: 'h2' })).run.id;
    const b = await oneSignalId(second);
    expect(a).not.toBe(b);
    expect((await loadRecorded(deps, first)).signals.map((s) => s.id)).toEqual([a]);
    expect((await loadRecorded(deps, second)).signals.map((s) => s.id)).toEqual([b]);
  });

  it('los resultados y decisiones de otra corrida no se mezclan', async () => {
    const first = await newRunId();
    const { signals } = await recordCloseEffects(deps, first, { signals: [approved(T1)], outcomes: [closed(T1)], closeAlerts: [] });
    await recordDecision(deps, { signalId: signals[0]!.id, kind: 'taken', markedAt: T2, telegramUpdateId: 1 });
    await closeRun(deps, first, T2);
    const second = (await openOrResumeRun(deps, { ...runInput, configHash: 'h2' })).run.id;
    expect(await loadRecorded(deps, second)).toEqual({ signals: [], decisions: [], outcomes: [] });
  });

  it('los montos numeric vuelven exactos', async () => {
    const runId = await newRunId();
    const { signals } = await recordCloseEffects(deps, runId, {
      signals: [approved(T1, 'SOLUSDT', { decisionPrice: 0.00012345, maxLossUsdt: 1.1 })],
      outcomes: [
        closed(T1, 'SOLUSDT', {
          entryPrice: 0.1,
          exitPrice: 0.30000001,
          netPnlUsdt: -0.07,
          feesUsdt: 0.0001,
          capitalAtOpen: 50.5,
        }),
      ],
      closeAlerts: [],
    });
    await recordDecision(deps, { signalId: signals[0]!.id, kind: 'entry_price', declaredPrice: 150.25, markedAt: T2, telegramUpdateId: 1 });
    const rec = await loadRecorded(deps, runId);
    expect(rec.signals[0]).toMatchObject({ decisionPrice: 0.00012345, maxLossUsdt: 1.1 });
    expect(rec.outcomes[0]).toMatchObject({ entryPrice: 0.1, exitPrice: 0.30000001, netPnlUsdt: -0.07, feesUsdt: 0.0001, capitalAtOpen: 50.5 });
    expect(rec.decisions[0]?.declaredPrice).toBe(150.25);
  });
});
