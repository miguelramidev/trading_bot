// Tests del runner del modo papel con registro (TB-38) sobre PGlite: notifica solo lo insertado, turno perdido, notify que falla y su reenvío,
// base caída al registrar y recuperación sin renotificar, pendientes al arrancar, release, divergencia una sola vez, cola de cierres en orden
// y el caso multi-máquina (A se apaga sin liberar, B retoma al vencer el turno y no repite ninguna señal). Velas sintéticas, sin red ni Neon.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { parsePaperConfig } from '../config/paper.js';
import { defaultRiskConfig } from '../config/risk.js';
import { defaultTrendConfig } from '../config/trend.js';
import type { CloseInfo, LiveMarketData } from '../market/live-data.js';
import { HOUR_MS, T0, cycleBars, fastRegimeConfig, rawFrom1h, type Cycle } from '../../tests/helpers/backtest-scenarios.js';
import { createTestDb, type TestDb } from '../../tests/helpers/db.js';
import { startPaperRun } from './lease.js';
import { createPaperRunner, type NotifyEvent, type PaperRunner } from './paper-runner.js';
import type { PaperRun } from './replay.js';
import { bindStore, type NewSignal, type StoreDeps } from './store.js';

const SYMBOL = 'SOLUSDT';
const DAY_MS = 86_400_000;
/** Señal del DCA al cierre de la hora 296; la vela 297 toca el take profit y el resultado sale al cierre de la hora 298. */
const CYCLE: Cycle = { trend: 289, pullback: 6, after: 'tp' };
const SIGNAL_HOUR = 296;
const OUTCOME_HOUR = 298;
const full = rawFrom1h(SYMBOL, cycleBars([CYCLE]));
const hourAt = (n: number): number => T0 + n * HOUR_MS;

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
const paperConfig = parsePaperConfig({});

let t: TestDb;
let deps: StoreDeps;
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

const makeLogger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
type Logger = ReturnType<typeof makeLogger>;

function logged(logger: Logger, msg: string): Record<string, unknown>[] {
  return [logger.info, logger.warn, logger.error]
    .flatMap((fn) => fn.mock.calls as [Record<string, unknown>, string][])
    .filter(([, m]) => m === msg)
    .map(([context]) => context);
}

/** Datos en vivo falsos: `rawAt` entrega las velas cerradas hasta T; `fire` simula el cierre completo de T. */
function fakeData(): Pick<LiveMarketData, 'onCloseReady' | 'rawAt'> & { fire(t: number): void } {
  const listeners: ((t: number, info: CloseInfo) => void)[] = [];
  const upTo = <C extends { openTime: number }>(candles: readonly C[], span: number, at: number): C[] =>
    candles.filter((c) => c.openTime + span <= at);
  return {
    onCloseReady: (listener) => {
      listeners.push(listener);
    },
    rawAt: (at) => ({
      [SYMBOL]: {
        ...full,
        candles1h: upTo(full.candles1h, HOUR_MS, at),
        candles4h: upTo(full.candles4h, 4 * HOUR_MS, at),
        candles1d: upTo(full.candles1d, DAY_MS, at),
      },
    }),
    fire: (at) => listeners.forEach((l) => l(at, { late: false })),
  };
}

interface Machine {
  name: string;
  holder: string;
  runner: PaperRunner;
  logger: Logger;
  clock: { now: number };
  data: ReturnType<typeof fakeData>;
  store: ReturnType<typeof wrapStore>;
  notify: ReturnType<typeof makeNotify>;
  onLeaseLost: ReturnType<typeof vi.fn>;
  runId: number;
}

function wrapStore() {
  const real = bindStore(deps);
  return {
    ...real,
    recordCloseEffects: vi.fn(real.recordCloseEffects),
    renewLease: vi.fn(real.renewLease),
    releaseLease: vi.fn(real.releaseLease),
    markNotified: vi.fn(real.markNotified),
  };
}

function makeNotify() {
  let messageId = 100;
  return vi.fn<(event: NotifyEvent) => Promise<{ messageId: number | null }>>(() => Promise.resolve({ messageId: ++messageId }));
}

interface MachineOptions {
  name: string;
  takeOver?: boolean;
  /** Lo que ve el runner como "ahora" al arrancar (ms UTC). */
  now?: number;
}

async function startMachine(options: MachineOptions): Promise<Machine> {
  const holder = `inst-${options.name}`;
  const store = wrapStore();
  const lease = { holder, host: `host-${options.name}`, ttlMs: paperConfig.leaseTtlMs };
  const started = await startPaperRun(store, {
    lease,
    takeOver: options.takeOver ?? false,
    configHash: 'h1',
    config: { capital: 20 },
    startedAt: T0,
  });
  const logger = makeLogger();
  const data = fakeData();
  const notify = makeNotify();
  const onLeaseLost = vi.fn();
  const clock = { now: options.now ?? hourAt(SIGNAL_HOUR - 3) };
  const runner = createPaperRunner({
    run,
    data,
    config: paperConfig,
    logger,
    clock: { now: () => clock.now },
    registry: { store, notify, runId: started.run.id, lease, recorded: started.recorded, onLeaseLost },
  });
  return { name: options.name, holder, runner, logger, clock, data, store, notify, onLeaseLost, runId: started.run.id };
}

/** El cierre de la hora `h` llega 2 s después de T (a tiempo, no atrasado) y se espera a que el runner termine. */
async function close(m: Machine, h: number): Promise<void> {
  m.clock.now = hourAt(h) + 2_000;
  m.data.fire(hourAt(h));
  await m.runner.idle();
}

interface SignalDb {
  id: number;
  status: string;
  decided_at: Date;
  notified_at: Date | null;
  telegram_message_id: number | null;
  notify_error: string | null;
}

async function dbSignals(status?: string): Promise<SignalDb[]> {
  const res = await t.client.query<SignalDb>(
    `select id, status, decided_at, notified_at, telegram_message_id::int as telegram_message_id, notify_error from signals ${
      status === undefined ? '' : `where status = '${status}'`
    } order by id`,
  );
  return res.rows;
}

async function dbOutcomes(): Promise<{ signal_id: number; status: string; notified_at: Date | null; notify_error: string | null }[]> {
  return (await t.client.query<{ signal_id: number; status: string; notified_at: Date | null; notify_error: string | null }>(
    'select signal_id::int as signal_id, status, notified_at, notify_error from outcomes order by signal_id',
  )).rows;
}

async function leaseHolder(): Promise<string | null> {
  return (await t.client.query<{ lease_holder: string | null }>('select lease_holder from runs where ended_at is null')).rows[0]?.lease_holder ?? null;
}

async function expireLease(): Promise<void> {
  await t.client.exec("update runs set lease_until = now() - interval '1 second' where ended_at is null and lease_until is not null");
}

const kinds = (m: Machine, kind: NotifyEvent['kind']): NotifyEvent[] => m.notify.mock.calls.map(([event]) => event).filter((e) => e.kind === kind);

describe('registro y aviso de lo insertado', () => {
  it('registra la señal y la avisa una sola vez, con el id de fila, y guarda el mensaje de Telegram', async () => {
    const a = await startMachine({ name: 'A' });
    await close(a, SIGNAL_HOUR - 1);
    expect(a.notify).not.toHaveBeenCalled();
    await close(a, SIGNAL_HOUR);

    const [event] = kinds(a, 'signal');
    expect(a.notify).toHaveBeenCalledTimes(1);
    expect(event).toMatchObject({ kind: 'signal', signal: { symbol: SYMBOL, strategy: 'dca', late: false } });
    const rows = await dbSignals('approved');
    expect(rows).toHaveLength(1);
    expect(event?.kind === 'signal' && event.signal.id).toBe(rows[0]?.id);
    expect(rows[0]?.decided_at.getTime()).toBe(hourAt(SIGNAL_HOUR));
    expect(rows[0]?.notified_at).not.toBeNull();
    expect(rows[0]?.telegram_message_id).toBe(101);

    // Cierres siguientes y el mismo cierre repetido: nada nuevo, nada que avisar.
    await close(a, SIGNAL_HOUR);
    await close(a, SIGNAL_HOUR + 1);
    expect(a.notify).toHaveBeenCalledTimes(1);
    expect(await dbSignals('approved')).toHaveLength(1);
  });

  it('un duplicado (el runner no sabía que ya estaba registrado) no se avisa de nuevo', async () => {
    const first = await startMachine({ name: 'A' });
    await close(first, SIGNAL_HOUR);
    expect(first.notify).toHaveBeenCalledTimes(1);

    // Mismo turno, pero un runner con la memoria vacía: recalcula la señal como nueva e intenta insertarla.
    const store = wrapStore();
    const logger = makeLogger();
    const data = fakeData();
    const notify = makeNotify();
    const clock = { now: hourAt(SIGNAL_HOUR) + 2_000 };
    const runner = createPaperRunner({
      run,
      data,
      config: paperConfig,
      logger,
      clock: { now: () => clock.now },
      registry: {
        store,
        notify,
        runId: first.runId,
        lease: { holder: 'inst-A', host: 'host-A', ttlMs: paperConfig.leaseTtlMs },
        recorded: { signals: [], decisions: [], outcomes: [] },
      },
    });
    data.fire(hourAt(SIGNAL_HOUR));
    await runner.idle();
    expect(store.recordCloseEffects).toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(await dbSignals('approved')).toHaveLength(1);
  });

  it('el resultado de la señal se avisa una sola vez y queda marcado', async () => {
    const a = await startMachine({ name: 'A' });
    for (const h of [SIGNAL_HOUR, SIGNAL_HOUR + 1, OUTCOME_HOUR, OUTCOME_HOUR + 1, OUTCOME_HOUR + 2]) await close(a, h);
    const outcomes = kinds(a, 'outcome');
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ kind: 'outcome', outcome: { status: 'closed', exitReason: 'take_profit' } });
    const rows = await dbOutcomes();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('closed');
    expect(rows[0]?.notified_at).not.toBeNull();
    expect(kinds(a, 'signal')).toHaveLength(1);
  });

  it('si Telegram no devuelve id de mensaje, igual marca el envío con telegram_message_id nulo', async () => {
    const a = await startMachine({ name: 'A' });
    a.notify.mockResolvedValue({ messageId: null });
    await close(a, SIGNAL_HOUR);
    const [row] = await dbSignals('approved');
    expect(row?.notified_at).not.toBeNull();
    expect(row?.telegram_message_id).toBeNull();
  });
});

describe('marca que falla tras un envío exitoso (I1)', () => {
  it('no renotifica y reintenta la marca en el cierre siguiente', async () => {
    const a = await startMachine({ name: 'A' });
    a.store.markNotified.mockRejectedValueOnce(new Error('conexión caída'));
    await close(a, SIGNAL_HOUR);
    expect(a.notify).toHaveBeenCalledTimes(1);
    expect((await dbSignals('approved'))[0]?.notified_at).toBeNull();

    await close(a, SIGNAL_HOUR + 1);
    expect(a.notify).toHaveBeenCalledTimes(1);
    expect((await dbSignals('approved'))[0]?.notified_at).not.toBeNull();
    expect(a.store.markNotified).toHaveBeenCalledTimes(2);
  });

  it('release() intenta marcar lo pendiente antes de liberar el turno', async () => {
    const a = await startMachine({ name: 'A' });
    a.store.markNotified.mockRejectedValueOnce(new Error('conexión caída'));
    await close(a, SIGNAL_HOUR);
    await a.runner.release();
    expect((await dbSignals('approved'))[0]?.notified_at).not.toBeNull();
    expect(await leaseHolder()).toBeNull();
  });
});

describe('marca que falla y cambio de máquina (I1)', () => {
  it('falla la marca, A hace release (que la reintenta), B arranca y no reenvía la señal', async () => {
    const a = await startMachine({ name: 'A' });
    a.store.markNotified.mockRejectedValueOnce(new Error('conexión caída'));
    await close(a, SIGNAL_HOUR);
    expect(a.notify).toHaveBeenCalledTimes(1);
    expect((await dbSignals('approved'))[0]?.notified_at).toBeNull();

    await a.runner.release();
    expect(await leaseHolder()).toBeNull();

    const b = await startMachine({ name: 'B', now: hourAt(SIGNAL_HOUR + 1) });
    await close(b, SIGNAL_HOUR + 1);
    expect(kinds(b, 'signal')).toHaveLength(0);
    expect(a.notify).toHaveBeenCalledTimes(1);
    expect(await dbSignals('approved')).toHaveLength(1);
  });
});

describe('turno', () => {
  it('renueva el turno en cada cierre (también si ya venció y nadie lo tomó)', async () => {
    const a = await startMachine({ name: 'A' });
    await expireLease();
    await close(a, SIGNAL_HOUR - 1);
    expect(a.store.renewLease).toHaveBeenCalledTimes(1);
    const res = await t.client.query<{ ok: boolean }>('select lease_until > now() as ok from runs where ended_at is null');
    expect(res.rows[0]?.ok).toBe(true);
  });

  it('si otra máquina tomó el turno: loguea lease_lost, no escribe ni notifica y avisa una vez a onLeaseLost', async () => {
    const a = await startMachine({ name: 'A' });
    await close(a, SIGNAL_HOUR - 1);
    await startMachine({ name: 'B', takeOver: true });
    expect(await leaseHolder()).toBe('inst-B');

    await close(a, SIGNAL_HOUR);
    await close(a, SIGNAL_HOUR + 1);
    expect(logged(a.logger, 'lease_lost')).toHaveLength(1);
    expect(a.onLeaseLost).toHaveBeenCalledTimes(1);
    expect(a.notify).not.toHaveBeenCalled();
    // Solo el cierre anterior a perder el turno llegó a registrar; los dos de después no.
    expect(a.store.recordCloseEffects).toHaveBeenCalledTimes(1);
    expect(await dbSignals('approved')).toHaveLength(0);
    expect(await leaseHolder()).toBe('inst-B');
  });

  it('release() no libera el turno si se perdió; si es propio lo libera, y después no procesa más cierres', async () => {
    const lost = await startMachine({ name: 'A' });
    await startMachine({ name: 'B', takeOver: true });
    await close(lost, SIGNAL_HOUR - 1);
    await lost.runner.release();
    expect(lost.store.releaseLease).not.toHaveBeenCalled();
    expect(await leaseHolder()).toBe('inst-B');
  });

  it('release() del dueño libera el turno y deja de procesar cierres', async () => {
    const a = await startMachine({ name: 'A' });
    await close(a, SIGNAL_HOUR - 1);
    await a.runner.release();
    expect(a.store.releaseLease).toHaveBeenCalledWith(a.runId, 'inst-A');
    expect(await leaseHolder()).toBeNull();

    const replaysBefore = logged(a.logger, 'paper_replay').length;
    await close(a, SIGNAL_HOUR);
    expect(logged(a.logger, 'paper_replay')).toHaveLength(replaysBefore);
    expect(a.notify).not.toHaveBeenCalled();
    await a.runner.release();
    expect(await leaseHolder()).toBeNull();
  });

  it('si no se puede renovar el turno por un error de base, sigue y lo avisa en el log', async () => {
    const a = await startMachine({ name: 'A' });
    a.store.renewLease.mockRejectedValueOnce(new Error('conexión caída'));
    await close(a, SIGNAL_HOUR);
    expect(logged(a.logger, 'paper_lease_renew_failed')).toHaveLength(1);
    expect(a.onLeaseLost).not.toHaveBeenCalled();
    expect(await dbSignals('approved')).toHaveLength(1);
  });
});

describe('notify que falla', () => {
  it('anota el error, deja la señal pendiente y la reenvía en el cierre siguiente una sola vez', async () => {
    const a = await startMachine({ name: 'A' });
    a.notify.mockRejectedValueOnce(new Error('telegram 502'));
    await close(a, SIGNAL_HOUR);
    let [row] = await dbSignals('approved');
    expect(row?.notified_at).toBeNull();
    expect(row?.notify_error).toBe('telegram 502');
    expect(logged(a.logger, 'paper_notify_failed')).toHaveLength(1);

    await close(a, SIGNAL_HOUR + 1);
    expect(kinds(a, 'signal')).toHaveLength(2);
    [row] = await dbSignals('approved');
    expect(row?.notified_at).not.toBeNull();
    expect(row?.notify_error).toBeNull();

    await close(a, SIGNAL_HOUR + 2);
    await close(a, SIGNAL_HOUR + 3);
    expect(kinds(a, 'signal')).toHaveLength(2);
  });

  it('el reenvío sale marcado como atrasado', async () => {
    const a = await startMachine({ name: 'A' });
    a.notify.mockRejectedValueOnce(new Error('telegram 502'));
    await close(a, SIGNAL_HOUR);
    await close(a, SIGNAL_HOUR + 1);
    const resent = kinds(a, 'signal')[1];
    expect(resent?.kind === 'signal' && resent.signal.late).toBe(true);
  });

  it('un resultado que no se pudo avisar se reintenta y queda marcado', async () => {
    const a = await startMachine({ name: 'A' });
    for (const h of [SIGNAL_HOUR, SIGNAL_HOUR + 1]) await close(a, h);
    a.notify.mockRejectedValueOnce(new Error('telegram 429'));
    await close(a, OUTCOME_HOUR);
    let [outcome] = await dbOutcomes();
    expect(outcome?.notified_at).toBeNull();
    expect(outcome?.notify_error).toBe('telegram 429');

    await close(a, OUTCOME_HOUR + 1);
    expect(kinds(a, 'outcome')).toHaveLength(2);
    [outcome] = await dbOutcomes();
    expect(outcome?.notified_at).not.toBeNull();
    expect(outcome?.notify_error).toBeNull();
  });

  it('si notify falla con algo que no es Error, igual lo anota', async () => {
    const a = await startMachine({ name: 'A' });
    a.notify.mockRejectedValueOnce('boom');
    await close(a, SIGNAL_HOUR);
    const [row] = await dbSignals('approved');
    expect(row?.notify_error).toBe('boom');
  });
});

describe('base caída al registrar', () => {
  it('avisa igual con id nulo, no guarda nada, y al recuperarse registra sin volver a avisar', async () => {
    const a = await startMachine({ name: 'A' });
    await close(a, SIGNAL_HOUR - 1);
    a.store.recordCloseEffects.mockRejectedValueOnce(new Error('connection terminated'));
    await close(a, SIGNAL_HOUR);

    expect(logged(a.logger, 'paper_record_failed')).toHaveLength(1);
    expect(kinds(a, 'signal')).toHaveLength(1);
    const first = kinds(a, 'signal')[0];
    expect(first?.kind === 'signal' && first.signal.id).toBeNull();
    expect(await dbSignals('approved')).toHaveLength(0);

    // La base vuelve: el cierre siguiente inserta la señal y marca el envío viejo, sin otro mensaje.
    await close(a, SIGNAL_HOUR + 1);
    expect(a.notify).toHaveBeenCalledTimes(1);
    const rows = await dbSignals('approved');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.notified_at).not.toBeNull();
    expect(rows[0]?.telegram_message_id).toBe(101);

    // El cierre SIGNAL_HOUR + 2 es el del resultado (OUTCOME_HOUR): nace ahí y sale una vez; la señal no se repite.
    await close(a, SIGNAL_HOUR + 2);
    expect(kinds(a, 'signal')).toHaveLength(1);
    expect(kinds(a, 'outcome')).toHaveLength(1);
    expect(a.notify).toHaveBeenCalledTimes(2);
    expect(await dbSignals('approved')).toHaveLength(1);
    const [outcome] = await dbOutcomes();
    expect(outcome?.notified_at).not.toBeNull();

    await close(a, SIGNAL_HOUR + 3);
    expect(a.notify).toHaveBeenCalledTimes(2);
  });

  it('con la base caída dos cierres seguidos y de vuelta en el tercero, señal y resultado se avisan una sola vez y quedan marcados', async () => {
    const a = await startMachine({ name: 'A' });
    await close(a, SIGNAL_HOUR - 1);
    a.store.recordCloseEffects.mockRejectedValueOnce(new Error('connection terminated'));
    a.store.recordCloseEffects.mockRejectedValueOnce(new Error('connection terminated'));
    await close(a, SIGNAL_HOUR);
    await close(a, SIGNAL_HOUR + 1);
    expect(await dbSignals()).toHaveLength(0);
    await close(a, OUTCOME_HOUR); // la base vuelve
    await close(a, OUTCOME_HOUR + 1);
    await close(a, OUTCOME_HOUR + 2);

    expect(kinds(a, 'signal')).toHaveLength(1);
    expect(kinds(a, 'outcome')).toHaveLength(1);
    expect(a.notify).toHaveBeenCalledTimes(2);
    const signals = await dbSignals('approved');
    expect(signals).toHaveLength(1);
    expect(signals[0]?.notified_at).not.toBeNull();
    const outcomes = await dbOutcomes();
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.status).toBe('closed');
    expect(outcomes[0]?.notified_at).not.toBeNull();
  });

  it('con la base caída varios cierres seguidos no se repite el aviso de la misma señal', async () => {
    const a = await startMachine({ name: 'A' });
    a.store.recordCloseEffects.mockRejectedValue(new Error('connection terminated'));
    await close(a, SIGNAL_HOUR);
    await close(a, SIGNAL_HOUR + 1);
    await close(a, SIGNAL_HOUR + 2);
    expect(kinds(a, 'signal')).toHaveLength(1);
    a.store.recordCloseEffects.mockRestore();
  });

  it('si la base cae y el resultado llega después, el resultado se avisa una sola vez y la señal ya registrada no se repite', async () => {
    const a = await startMachine({ name: 'A' });
    for (const h of [SIGNAL_HOUR, SIGNAL_HOUR + 1]) await close(a, h);
    a.store.recordCloseEffects.mockRejectedValueOnce(new Error('connection terminated'));
    await close(a, OUTCOME_HOUR);
    expect(kinds(a, 'outcome')).toHaveLength(1);
    await close(a, OUTCOME_HOUR + 1);
    await close(a, OUTCOME_HOUR + 2);
    expect(kinds(a, 'outcome')).toHaveLength(1);
    expect(kinds(a, 'signal')).toHaveLength(1);
    const [outcome] = await dbOutcomes();
    expect(outcome?.status).toBe('closed');
    expect(outcome?.notified_at).not.toBeNull();
  });
});

describe('pendientes al arrancar', () => {
  it('lo que quedó sin avisar se reenvía al arrancar (atrasado) y no se repite después', async () => {
    const a = await startMachine({ name: 'A' });
    a.notify.mockRejectedValue(new Error('telegram caído'));
    await close(a, SIGNAL_HOUR);
    expect(await dbSignals('approved')).toHaveLength(1);
    await a.runner.release();

    const b = await startMachine({ name: 'B', now: hourAt(SIGNAL_HOUR) + 5_000 });
    await b.runner.idle();
    expect(kinds(b, 'signal')).toHaveLength(1);
    const resent = kinds(b, 'signal')[0];
    expect(resent?.kind === 'signal' && resent.signal.late).toBe(true);
    const [row] = await dbSignals('approved');
    expect(row?.notified_at).not.toBeNull();

    await close(b, SIGNAL_HOUR + 1);
    await close(b, SIGNAL_HOUR + 2);
    expect(kinds(b, 'signal')).toHaveLength(1);
    expect(logged(b.logger, 'paper_resend_pending')).toHaveLength(1);
  });

  it('sin pendientes no avisa nada al arrancar', async () => {
    const a = await startMachine({ name: 'A' });
    await a.runner.idle();
    expect(a.notify).not.toHaveBeenCalled();
    expect(logged(a.logger, 'paper_resend_pending')).toEqual([]);
  });
});

describe('divergencias y cola', () => {
  it('una divergencia con lo ya registrado se loguea una sola vez aunque el recálculo la repita en cada cierre', async () => {
    const seed = await startMachine({ name: 'A' });
    const stale: NewSignal = {
      symbol: SYMBOL,
      strategy: 'dca',
      decidedAt: new Date(hourAt(SIGNAL_HOUR)),
      status: 'strategy_rejected',
      rejectCode: 'dca:no_pullback',
      rejectReason: 'sin retroceso',
      regime: 'tendencia_alcista',
      dailyTrend: 'alcista',
      decisionPrice: 150,
    };
    await seed.store.recordCloseEffects(seed.runId, { signals: [stale], outcomes: [], closeAlerts: [] });

    const a = await startMachine({ name: 'A' });
    for (const h of [SIGNAL_HOUR, SIGNAL_HOUR + 1, SIGNAL_HOUR + 2]) await close(a, h);
    expect(logged(a.logger, 'paper_divergence')).toHaveLength(1);
    expect(a.notify).not.toHaveBeenCalled();
  });

  it('dos cierres seguidos (sin esperar al primero) se procesan en cola, de a uno y en orden', async () => {
    const a = await startMachine({ name: 'A' });
    let inFlight = 0;
    let maxInFlight = 0;
    const real = a.store.recordCloseEffects.getMockImplementation();
    a.store.recordCloseEffects.mockImplementation(async (runId, effects) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
      try {
        return await (real as NonNullable<typeof real>)(runId, effects);
      } finally {
        inFlight -= 1;
      }
    });
    a.clock.now = hourAt(SIGNAL_HOUR + 1) + 2_000;
    a.data.fire(hourAt(SIGNAL_HOUR - 1));
    a.data.fire(hourAt(SIGNAL_HOUR));
    a.data.fire(hourAt(SIGNAL_HOUR + 1));
    await a.runner.idle();

    expect(maxInFlight).toBe(1);
    const order = logged(a.logger, 'paper_replay').map((r) => r.t);
    expect(order).toEqual([hourAt(SIGNAL_HOUR - 1), hourAt(SIGNAL_HOUR), hourAt(SIGNAL_HOUR + 1)].map((ms) => new Date(ms).toISOString()));
    expect(kinds(a, 'signal')).toHaveLength(1);
  });
});

describe('multi-máquina', () => {
  it('A procesa y se apaga sin liberar; sin vencer el turno B recibe lease_held', async () => {
    const a = await startMachine({ name: 'A' });
    await close(a, SIGNAL_HOUR);
    // A se apaga sin release: el turno sigue vivo hasta que venza.
    await expect(startMachine({ name: 'B' })).rejects.toMatchObject({ code: 'lease_held' });
    expect(await leaseHolder()).toBe('inst-A');
  });

  it('al vencer el turno B toma la corrida, sigue desde lo registrado y no repite ninguna señal ni resultado de A', async () => {
    const a = await startMachine({ name: 'A' });
    for (const h of [SIGNAL_HOUR - 1, SIGNAL_HOUR, SIGNAL_HOUR + 1]) await close(a, h);
    expect(kinds(a, 'signal')).toHaveLength(1);
    const keyOf = (r: { symbol: string; strategy: string; decidedAt: number }): string => `${r.symbol}|${r.strategy}|${r.decidedAt}`;
    const recordedByA = a.runner.recorded().map(keyOf).sort();
    const idsByA = (await dbSignals()).map((s) => s.id);

    await expireLease();
    const b = await startMachine({ name: 'B', now: hourAt(OUTCOME_HOUR) });
    expect(b.runId).toBe(a.runId);
    expect(await leaseHolder()).toBe('inst-B');
    // B parte con exactamente lo que A tenía registrado.
    expect(b.runner.recorded().map(keyOf).sort()).toEqual(recordedByA);

    for (const h of [OUTCOME_HOUR, OUTCOME_HOUR + 1, OUTCOME_HOUR + 2]) await close(b, h);

    // B no repite la señal de A y sí avisa el resultado, una sola vez.
    expect(kinds(b, 'signal')).toEqual([]);
    expect(kinds(b, 'outcome')).toHaveLength(1);
    expect((await dbSignals()).slice(0, idsByA.length).map((s) => s.id)).toEqual(idsByA);
    expect(await dbSignals('approved')).toHaveLength(1);
    expect(await dbOutcomes()).toHaveLength(1);
    expect(logged(b.logger, 'paper_signal').filter((s) => s.status === 'approved')).toEqual([]);

    // Si A despierta, ya no tiene el turno: no escribe ni avisa.
    await close(a, OUTCOME_HOUR + 3);
    expect(logged(a.logger, 'lease_lost')).toHaveLength(1);
    expect(a.onLeaseLost).toHaveBeenCalledTimes(1);
    expect(kinds(a, 'signal')).toHaveLength(1);
    expect(kinds(a, 'outcome')).toEqual([]);
    expect(await leaseHolder()).toBe('inst-B');
  });

  it('lo que A dejó sin avisar lo avisa B una sola vez al tomar el turno', async () => {
    const a = await startMachine({ name: 'A' });
    a.notify.mockRejectedValue(new Error('telegram caído'));
    await close(a, SIGNAL_HOUR);
    await close(a, SIGNAL_HOUR + 1);
    await expireLease();

    const b = await startMachine({ name: 'B', now: hourAt(SIGNAL_HOUR + 2) });
    await b.runner.idle();
    await close(b, SIGNAL_HOUR + 2);
    await close(b, SIGNAL_HOUR + 3);
    expect(kinds(b, 'signal')).toHaveLength(1);
    expect(kinds(b, 'signal')[0]).toMatchObject({ signal: { late: true } });
    const [row] = await dbSignals('approved');
    expect(row?.notified_at).not.toBeNull();
  });
});
