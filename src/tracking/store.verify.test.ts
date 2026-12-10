// Verificación de TB-14 con PGlite: lote de cierre con la forma real de reconcile (aprobada, risk_rejected, skipped_gap sin código,
// regime null), repetición sin duplicar, avisos decididos contra enviados (cierre y resultado), orden de pendientes y error de envío.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../tests/helpers/db.js';
import {
  listPendingCloseAlerts,
  listPendingOutcomes,
  loadRecorded,
  markCloseAlertSent,
  markOutcomeNotified,
  markOutcomeNotifyError,
  openOrResumeRun,
  recordCloseEffects,
  type CloseEffects,
  type NewOutcome,
  type NewSignal,
  type StoreDeps,
} from './store.js';

let t: TestDb;
let deps: StoreDeps;
const H = (n: number): Date => new Date(Date.UTC(2026, 0, 1, n));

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

async function runId(): Promise<number> {
  return (await openOrResumeRun(deps, { mode: 'paper', configHash: 'h', config: {}, startedAt: H(0) })).run.id;
}

const approved = (at: Date, symbol: string): NewSignal => ({
  symbol, strategy: 'dca', decidedAt: at, status: 'approved', side: 'long', regime: 'tendencia_alcista', dailyTrend: 'alcista',
  decisionPrice: 150, plan: { kind: 'dca' }, summary: { maxLossUsdt: 1 }, maxLossUsdt: 1, late: false,
});

const closedOutcome = (at: Date, symbol: string, closedAt: Date): NewOutcome => ({
  signal: { symbol, strategy: 'dca', decidedAt: at }, source: 'simulated', status: 'closed', openedAt: at, entryPrice: 150,
  closedAt, exitReason: 'take_profit', exitPrice: 153, capitalAtOpen: 50, riskUsdt: 1, grossPnlUsdt: 0.5, feesUsdt: 0.05, fundingUsdt: 0.01, netPnlUsdt: 0.44,
});

function realBatch(): CloseEffects {
  return {
    signals: [
      approved(H(1), 'SOLUSDT'),
      { symbol: 'BTCUSDT', strategy: 'dca', decidedAt: H(1), status: 'risk_rejected', rejectCode: 'risk:max_open_bots', rejectReason: 'Hay demasiados bots abiertos', regime: 'lateral', dailyTrend: 'ninguna', decisionPrice: 60000 },
      { symbol: 'ETHUSDT', strategy: 'dca', decidedAt: H(1), status: 'skipped_gap', regime: null, dailyTrend: 'ninguna', decisionPrice: 3000 },
    ],
    outcomes: [closedOutcome(H(1), 'SOLUSDT', H(5))],
    closeAlerts: [{ signal: { symbol: 'SOLUSDT', strategy: 'dca', decidedAt: H(1) }, at: H(3) }],
  };
}

describe('lote real de reconcile', () => {
  it('se guarda entero: aprobada, risk_rejected, skipped_gap sin código y regime null, con resultado y aviso', async () => {
    const id = await runId();
    const applied = await recordCloseEffects(deps, id, realBatch());
    expect(applied.signals).toHaveLength(3);
    expect(applied.outcomes).toHaveLength(1);
    expect(applied.closeAlerts).toHaveLength(1);
    const rec = await loadRecorded(deps, id);
    const gap = rec.signals.find((s) => s.status === 'skipped_gap')!;
    expect(gap.regime).toBeNull();
    expect(gap.rejectCode).toBeNull();
    expect(rec.signals.find((s) => s.status === 'risk_rejected')!.rejectCode).toBe('risk:max_open_bots');
    expect(rec.outcomes[0]!.netPnlUsdt).toBe(0.44);
    expect(rec.signals.find((s) => s.symbol === 'SOLUSDT')!.closeAlertAt).toEqual(H(3));
  });

  it('el mismo lote repetido no duplica ni devuelve nada', async () => {
    const id = await runId();
    await recordCloseEffects(deps, id, realBatch());
    const again = await recordCloseEffects(deps, id, realBatch());
    expect(again).toEqual({ signals: [], outcomes: [], closeAlerts: [] });
    const rec = await loadRecorded(deps, id);
    expect(rec.signals).toHaveLength(3);
    expect(rec.outcomes).toHaveLength(1);
  });
});

describe('avisos decididos contra enviados', () => {
  it('el aviso de cierre sigue pendiente hasta markCloseAlertSent; la segunda marca da false', async () => {
    const id = await runId();
    const applied = await recordCloseEffects(deps, id, realBatch());
    const sol = applied.signals.find((s) => s.symbol === 'SOLUSDT')!.id;
    expect((await listPendingCloseAlerts(deps, id)).map((s) => s.id)).toEqual([sol]);
    expect(await markCloseAlertSent(deps, sol, H(4))).toBe(true);
    expect(await markCloseAlertSent(deps, sol, H(6))).toBe(false);
    expect(await listPendingCloseAlerts(deps, id)).toEqual([]);
    const rec = await loadRecorded(deps, id);
    expect(rec.signals.find((s) => s.id === sol)!.closeAlertSentAt).toEqual(H(4));
  });

  it('el resultado sigue pendiente hasta markOutcomeNotified; la segunda marca da false y no pisa la hora', async () => {
    const id = await runId();
    const applied = await recordCloseEffects(deps, id, realBatch());
    const sol = applied.signals.find((s) => s.symbol === 'SOLUSDT')!.id;
    const pending = await listPendingOutcomes(deps, id);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.signal.id).toBe(sol);
    expect(await markOutcomeNotified(deps, sol, H(6))).toBe(true);
    expect(await markOutcomeNotified(deps, sol, H(7))).toBe(false);
    expect(await listPendingOutcomes(deps, id)).toEqual([]);
    expect((await loadRecorded(deps, id)).outcomes[0]!.notifiedAt).toEqual(H(6));
  });

  it('un error de envío del resultado lo deja pendiente con el error; enviarlo después limpia el error', async () => {
    const id = await runId();
    const applied = await recordCloseEffects(deps, id, realBatch());
    const sol = applied.signals.find((s) => s.symbol === 'SOLUSDT')!.id;
    await markOutcomeNotifyError(deps, sol, 'telegram 502');
    const pending = await listPendingOutcomes(deps, id);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.outcome.notifyError).toBe('telegram 502');
    await markOutcomeNotified(deps, sol, H(8));
    expect((await loadRecorded(deps, id)).outcomes[0]!.notifyError).toBeNull();
    await markOutcomeNotifyError(deps, sol, 'tarde');
    expect((await loadRecorded(deps, id)).outcomes[0]!.notifyError).toBeNull();
  });
});

describe('orden de los pendientes', () => {
  it('listPendingCloseAlerts ordena por close_alert_at y, en empate, por id', async () => {
    const id = await runId();
    const syms = ['AUSDT', 'BUSDT', 'CUSDT', 'DUSDT'];
    await recordCloseEffects(deps, id, { signals: syms.map((s) => approved(H(1), s)), outcomes: [], closeAlerts: [] });
    // alertas: C a las 2, A a las 5, B y D a las 5 (empate) insertadas en orden D, B
    const k = (symbol: string) => ({ symbol, strategy: 'dca' as const, decidedAt: H(1) });
    await recordCloseEffects(deps, id, { signals: [], outcomes: [], closeAlerts: [
      { signal: k('AUSDT'), at: H(5) }, { signal: k('DUSDT'), at: H(5) }, { signal: k('CUSDT'), at: H(2) }, { signal: k('BUSDT'), at: H(5) },
    ] });
    const order = (await listPendingCloseAlerts(deps, id)).map((s) => s.symbol);
    expect(order).toEqual(['CUSDT', 'AUSDT', 'BUSDT', 'DUSDT']); // empate H(5) por id de señal: A(1), B(2), D(4)
  });

  it('listPendingOutcomes ordena por closed_at y, en empate, por signal_id; not_opened (sin closed_at) no rompe', async () => {
    const id = await runId();
    const syms = ['AUSDT', 'BUSDT', 'CUSDT', 'DUSDT'];
    await recordCloseEffects(deps, id, { signals: syms.map((s) => approved(H(1), s)), outcomes: [], closeAlerts: [] });
    await recordCloseEffects(deps, id, { signals: [], closeAlerts: [], outcomes: [
      closedOutcome(H(1), 'DUSDT', H(9)),
      closedOutcome(H(1), 'BUSDT', H(4)),
      closedOutcome(H(1), 'AUSDT', H(9)),
      { signal: { symbol: 'CUSDT', strategy: 'dca', decidedAt: H(1) }, source: 'simulated', status: 'not_opened' },
    ] });
    const order = (await listPendingOutcomes(deps, id)).map((p) => p.signal.symbol);
    // closed_at asc: B(4), A(9), D(9) (empate por signal_id), y el nulo al final (default de Postgres en asc)
    expect(order).toEqual(['BUSDT', 'AUSDT', 'DUSDT', 'CUSDT']);
  });
});
