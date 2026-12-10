// Prueba la migración del registro del modo papel con PGlite: sube, las claves únicas rechazan duplicados y los check rechazan lo inválido.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../tests/helpers/db.js';
import { decisions, outcomes, runs, signals } from './schema.js';

let t: TestDb;
const T = new Date('2026-01-01T01:00:00Z');

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await t.client.exec('TRUNCATE runs, signals, decisions, outcomes RESTART IDENTITY CASCADE');
});

async function newRun(mode = 'paper', endedAt: Date | null = null) {
  const [run] = await t.db
    .insert(runs)
    .values({ mode, startedAt: T, endedAt, configHash: 'abc', config: { capital: 50 } })
    .returning();
  return run!;
}

function signalValues(runId: number, overrides: Partial<typeof signals.$inferInsert> = {}) {
  return {
    runId,
    symbol: 'BTCUSDT',
    strategy: 'dca',
    decidedAt: T,
    status: 'approved',
    regime: 'tendencia_alcista',
    dailyTrend: 'alcista',
    decisionPrice: 100000.5,
    ...overrides,
  };
}

async function newSignal(runId: number, overrides: Partial<typeof signals.$inferInsert> = {}) {
  const [signal] = await t.db.insert(signals).values(signalValues(runId, overrides)).returning();
  return signal!;
}

describe('migración del registro del modo papel', () => {
  it('crea las cuatro tablas y no crea account_snapshots', async () => {
    const result = await t.client.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public' and table_name in ('runs','signals','decisions','outcomes','account_snapshots') order by table_name`,
    );
    const names = result.rows.map((r) => r.table_name);
    expect(names).toEqual(['decisions', 'outcomes', 'runs', 'signals']);
  });

  it('runs: una sola corrida abierta por modo, y el modo debe ser paper o live', async () => {
    await newRun('paper');
    await expect(newRun('paper')).rejects.toThrow();
    await expect(newRun('live')).resolves.toBeDefined();
    await expect(newRun('demo', T)).rejects.toThrow();
  });

  it('runs: una corrida cerrada no impide abrir otra', async () => {
    await newRun('paper', new Date('2026-01-29T00:00:00Z'));
    await expect(newRun('paper')).resolves.toBeDefined();
  });

  it('signals: la clave única rechaza el duplicado y ON CONFLICT DO NOTHING RETURNING no devuelve fila', async () => {
    const run = await newRun();
    const first = await t.db
      .insert(signals)
      .values(signalValues(run.id))
      .onConflictDoNothing()
      .returning({ id: signals.id });
    expect(first).toHaveLength(1);
    const again = await t.db
      .insert(signals)
      .values(signalValues(run.id))
      .onConflictDoNothing()
      .returning({ id: signals.id });
    expect(again).toHaveLength(0);
    await expect(t.db.insert(signals).values(signalValues(run.id))).rejects.toThrow();
    await expect(newSignal(run.id, { symbol: 'ETHUSDT' })).resolves.toBeDefined();
  });

  it('signals: las rechazadas exigen código y motivo; las aprobadas no los llevan', async () => {
    const run = await newRun();
    await expect(newSignal(run.id, { status: 'risk_rejected' })).rejects.toThrow();
    await expect(
      newSignal(run.id, { status: 'risk_rejected', rejectCode: 'risk:max_open_bots', rejectReason: 'Ya hay un bot abierto' }),
    ).resolves.toBeDefined();
    await expect(
      newSignal(run.id, { symbol: 'ETHUSDT', rejectCode: 'x', rejectReason: 'y' }),
    ).rejects.toThrow();
  });

  it('signals: skipped_gap va sin código ni motivo y el régimen puede ser null', async () => {
    const run = await newRun();
    await expect(newSignal(run.id, { status: 'skipped_gap', regime: null })).resolves.toBeDefined();
    await expect(newSignal(run.id, { symbol: 'ETHUSDT', status: 'skipped_gap', rejectCode: 'x', rejectReason: 'y' })).rejects.toThrow();
    await expect(newSignal(run.id, { symbol: 'SOLUSDT', status: 'strategy_rejected', rejectCode: 'dca:stop_too_close', rejectReason: 'Stop muy cerca' })).resolves.toBeDefined();
  });

  it('signals: rechaza estado, estrategia, lado y precio inválidos, y una corrida inexistente', async () => {
    const run = await newRun();
    await expect(newSignal(run.id, { status: 'otro', rejectCode: 'x', rejectReason: 'y' })).rejects.toThrow();
    await expect(newSignal(run.id, { strategy: 'otra' })).rejects.toThrow();
    await expect(newSignal(run.id, { side: 'buy' })).rejects.toThrow();
    await expect(newSignal(run.id, { decisionPrice: 0 })).rejects.toThrow();
    await expect(newSignal(9999)).rejects.toThrow();
  });

  it('decisions: telegram_update_id único; el duplicado no devuelve fila', async () => {
    const run = await newRun();
    const signal = await newSignal(run.id);
    const values = { signalId: signal.id, kind: 'taken', markedAt: T, telegramUpdateId: 77 };
    const first = await t.db.insert(decisions).values(values).onConflictDoNothing().returning({ id: decisions.id });
    expect(first).toHaveLength(1);
    const again = await t.db.insert(decisions).values(values).onConflictDoNothing().returning({ id: decisions.id });
    expect(again).toHaveLength(0);
    await expect(t.db.insert(decisions).values(values)).rejects.toThrow();
  });

  it('decisions: el precio declarado va solo con entry_price y el tipo debe ser válido', async () => {
    const run = await newRun();
    const signal = await newSignal(run.id);
    const base = { signalId: signal.id, markedAt: T };
    await expect(
      t.db.insert(decisions).values({ ...base, kind: 'entry_price', declaredPrice: 100010.25, telegramUpdateId: 1 }),
    ).resolves.toBeDefined();
    await expect(t.db.insert(decisions).values({ ...base, kind: 'entry_price', telegramUpdateId: 2 })).rejects.toThrow();
    await expect(
      t.db.insert(decisions).values({ ...base, kind: 'taken', declaredPrice: 5, telegramUpdateId: 3 }),
    ).rejects.toThrow();
    await expect(t.db.insert(decisions).values({ ...base, kind: 'otra', telegramUpdateId: 4 })).rejects.toThrow();
  });

  it('outcomes: uno por señal; el duplicado no devuelve fila', async () => {
    const run = await newRun();
    const signal = await newSignal(run.id);
    const values = { signalId: signal.id, status: 'not_opened', source: 'simulated' };
    const first = await t.db.insert(outcomes).values(values).onConflictDoNothing().returning({ id: outcomes.signalId });
    expect(first).toHaveLength(1);
    const again = await t.db.insert(outcomes).values(values).onConflictDoNothing().returning({ id: outcomes.signalId });
    expect(again).toHaveLength(0);
  });

  it('outcomes: un resultado cerrado exige sus campos; rechaza motivos y fuentes inválidos', async () => {
    const run = await newRun();
    const signal = await newSignal(run.id);
    const closed = {
      signalId: signal.id,
      status: 'closed',
      source: 'simulated',
      openedAt: T,
      entryPrice: 100000,
      closedAt: new Date('2026-01-01T05:00:00Z'),
      exitReason: 'take_profit',
      exitPrice: 101000,
      netPnlUsdt: 0.37,
      grossPnlUsdt: 0.5,
      feesUsdt: 0.1,
      fundingUsdt: -0.03,
      riskUsdt: 1.5,
      capitalAtOpen: 50,
    };
    await expect(t.db.insert(outcomes).values({ ...closed, exitPrice: null })).rejects.toThrow();
    await expect(t.db.insert(outcomes).values({ ...closed, exitReason: 'otro' })).rejects.toThrow();
    await expect(t.db.insert(outcomes).values({ ...closed, source: 'otra' })).rejects.toThrow();
    for (const field of ['grossPnlUsdt', 'feesUsdt', 'fundingUsdt', 'riskUsdt', 'capitalAtOpen'] as const) {
      await expect(t.db.insert(outcomes).values({ ...closed, [field]: null }), field).rejects.toThrow();
    }
    await expect(t.db.insert(outcomes).values(closed)).resolves.toBeDefined();
  });

  it('outcomes: acepta todos los motivos de cierre de ExitReason, también los del Grid', async () => {
    const run = await newRun();
    const reasons = ['take_profit', 'stop', 'liquidation', 'close_signal', 'stop_bottom', 'stop_top', 'out_of_range', 'adx_trend', 'end_of_data'];
    for (const [i, exitReason] of reasons.entries()) {
      const signal = await newSignal(run.id, { symbol: `PAR${i}USDT` });
      await expect(
        t.db.insert(outcomes).values({
          signalId: signal.id, status: 'closed', source: 'simulated', openedAt: T, entryPrice: 1, closedAt: T,
          exitReason, exitPrice: 1, netPnlUsdt: 0, grossPnlUsdt: 0, feesUsdt: 0, fundingUsdt: 0, riskUsdt: 1, capitalAtOpen: 50,
        }),
        exitReason,
      ).resolves.toBeDefined();
    }
  });

  it('rechaza NaN e Infinity en precios y montos numeric', async () => {
    const run = await newRun();
    for (const bad of [NaN, Infinity, -Infinity]) {
      await expect(newSignal(run.id, { decisionPrice: bad }), `decision_price ${bad}`).rejects.toThrow();
      await expect(newSignal(run.id, { maxLossUsdt: bad }), `max_loss_usdt ${bad}`).rejects.toThrow();
    }
    const signal = await newSignal(run.id);
    await expect(
      t.db.insert(decisions).values({ signalId: signal.id, kind: 'entry_price', declaredPrice: NaN, markedAt: T, telegramUpdateId: 9 }),
    ).rejects.toThrow();
    for (const field of ['entryPrice', 'exitPrice', 'capitalAtOpen', 'riskUsdt', 'grossPnlUsdt', 'feesUsdt', 'fundingUsdt', 'netPnlUsdt'] as const) {
      await expect(
        t.db.insert(outcomes).values({ signalId: signal.id, status: 'not_opened', source: 'simulated', [field]: NaN }),
        field,
      ).rejects.toThrow();
    }
  });

  it('separa decidido de enviado: close_alert_sent_at en signals y notified_at y notify_error en outcomes', async () => {
    const run = await newRun();
    const signal = await newSignal(run.id, { closeAlertAt: T, closeAlertSentAt: null });
    expect(signal.closeAlertSentAt).toBeNull();
    const [outcome] = await t.db
      .insert(outcomes)
      .values({ signalId: signal.id, status: 'not_opened', source: 'simulated', notifyError: 'timeout' })
      .returning();
    expect(outcome).toMatchObject({ notifiedAt: null, notifyError: 'timeout' });
  });

  it('guarda precios y montos como numeric sin pérdida y fechas en UTC', async () => {
    const run = await newRun();
    const signal = await newSignal(run.id, { decisionPrice: 0.00001234, maxLossUsdt: 1.5 });
    const row = await t.client.query<{ decision_price: string; decided_at: string }>(
      `select decision_price::text, to_char(decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') as decided_at from signals where id = ${signal.id}`,
    );
    expect(row.rows[0]).toEqual({ decision_price: '0.00001234', decided_at: '2026-01-01T01:00:00' });
  });

  it('no se puede borrar una señal que tiene decisiones o resultados', async () => {
    const run = await newRun();
    const signal = await newSignal(run.id);
    await t.db.insert(decisions).values({ signalId: signal.id, kind: 'ignored', markedAt: T, telegramUpdateId: 5 });
    await expect(t.client.exec(`delete from signals where id = ${signal.id}`)).rejects.toThrow();
  });
});
