// Prueba openPaperRun (TB-38) con PGlite y el store real: corrida nueva, retomar, config_changed, turno ajeno (lease_held), --take-over
// confirmado y cancelado, --new-run (también sobre un turno ajeno) y la espera cuando la base no responde. Al final, el recorrido
// multi-máquina de punta a punta: A arranca y procesa un cierre, B recibe lease_held, B toma el turno, y A pierde el turno en el cierre
// siguiente sin escribir mientras B sigue sin repetir las señales de A. `confirm`, `now`, `sleep` y los datos de mercado son falsos; sin red ni Neon.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultPaperConfig, type PaperConfig } from '../config/paper.js';
import { defaultRiskConfig } from '../config/risk.js';
import { defaultTrendConfig } from '../config/trend.js';
import type { CloseInfo, LiveMarketData } from '../market/live-data.js';
import { PaperStartError } from '../tracking/lease.js';
import { createPaperRunner, type NotifyEvent } from '../tracking/paper-runner.js';
import type { PaperRun } from '../tracking/replay.js';
import { bindStore, type StoreDeps } from '../tracking/store.js';
import { HOUR_MS, T0, cycleBars, fastRegimeConfig, rawFrom1h, type Cycle } from '../../tests/helpers/backtest-scenarios.js';
import { createTestDb, type TestDb } from '../../tests/helpers/db.js';
import { openPaperRun, type OpenRunDeps } from './dev-start.js';
import type { DevArgs } from './dev-args.js';

const SYMBOL = 'SOLUSDT';
const DAY_MS = 86_400_000;
const NOW = T0 - 1; // la próxima hora en punto es T0
const NONE: DevArgs = { newRun: false, takeOver: false };
const A = { holder: 'inst-A', host: 'host-A', ttlMs: defaultPaperConfig.leaseTtlMs };
const B = { holder: 'inst-B', host: 'host-B', ttlMs: defaultPaperConfig.leaseTtlMs };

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

function openDeps(lease: OpenRunDeps['lease'], overrides: Partial<OpenRunDeps> = {}) {
  const confirm = vi.fn<OpenRunDeps['confirm']>(() => Promise.resolve(true));
  const logger = { info: vi.fn(), warn: vi.fn() };
  const value: OpenRunDeps = {
    store: bindStore(deps),
    lease,
    symbols: [SYMBOL],
    paper: defaultPaperConfig,
    now: () => NOW,
    confirm,
    sleep: vi.fn(() => Promise.resolve()),
    logger,
    config: defaultPaperConfig,
    ...overrides,
  };
  return { value, confirm, logger };
}

interface RunDb {
  id: number;
  ended_at: Date | null;
  lease_holder: string | null;
  started_at: Date;
}
async function runsInDb(): Promise<RunDb[]> {
  return (await t.client.query<RunDb>('select id::int as id, ended_at, lease_holder, started_at from runs order by id')).rows;
}
const openRun = async (): Promise<RunDb | undefined> => (await runsInDb()).find((r) => r.ended_at === null);
const expireLease = () => t.client.exec("update runs set lease_until = now() - interval '1 second' where ended_at is null and lease_until is not null");

describe('openPaperRun: corrida nueva y retomada', () => {
  it('sin corrida abierta crea una con el turno tomado y el inicio en la próxima hora en punto', async () => {
    const { value } = openDeps(A);
    const opened = await openPaperRun(NONE, value);
    expect(opened.started.resumed).toBe(false);
    expect(opened.started.run.leaseHolder).toBe('inst-A');
    expect(opened.run.startedAt).toBe(T0);
    expect(opened.run.symbols).toEqual([SYMBOL]);
    expect(await runsInDb()).toHaveLength(1);
  });

  it('retomar con la misma configuración devuelve la misma corrida y el inicio original, aunque pase el tiempo', async () => {
    const first = await openPaperRun(NONE, openDeps(A).value);
    const later = openDeps(A, { now: () => T0 + 30 * HOUR_MS + 5 });
    const again = await openPaperRun(NONE, later.value);
    expect(again.started.resumed).toBe(true);
    expect(again.started.run.id).toBe(first.started.run.id);
    expect(again.run.startedAt).toBe(T0);
    expect(await runsInDb()).toHaveLength(1);
  });

  it('un cambio en la configuración rechaza con config_changed, nombra el parámetro y sugiere --new-run', async () => {
    await openPaperRun(NONE, openDeps(A).value);
    const changed: PaperConfig = { ...defaultPaperConfig, lateAfterMs: 999_000 };
    const error = await openPaperRun(NONE, openDeps(A, { paper: changed }).value).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaperStartError);
    expect((error as PaperStartError).code).toBe('config_changed');
    expect((error as Error).message).toContain('paper.lateAfterMs');
    expect((error as Error).message).toContain('--new-run');
    expect(await runsInDb()).toHaveLength(1);
  });

  it('otro par en la lista también da config_changed', async () => {
    await openPaperRun(NONE, openDeps(A).value);
    await expect(openPaperRun(NONE, openDeps(A, { symbols: [SYMBOL, 'XRPUSDT'] }).value)).rejects.toMatchObject({ code: 'config_changed' });
  });
});

describe('openPaperRun: turno ajeno', () => {
  it('con el turno vivo de otra máquina da lease_held, nombra el host y no pregunta ni cambia nada', async () => {
    await openPaperRun(NONE, openDeps(A).value);
    const b = openDeps(B);
    const error = await openPaperRun(NONE, b.value).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaperStartError);
    expect((error as PaperStartError).code).toBe('lease_held');
    expect((error as Error).message).toContain('host-A');
    expect(b.confirm).not.toHaveBeenCalled();
    expect((await openRun())?.lease_holder).toBe('inst-A');
  });

  it('un turno vencido de otra máquina se toma sin preguntar', async () => {
    await openPaperRun(NONE, openDeps(A).value);
    await expireLease();
    const b = openDeps(B);
    const opened = await openPaperRun({ newRun: false, takeOver: true }, b.value);
    expect(opened.started.resumed).toBe(true);
    expect(b.confirm).not.toHaveBeenCalled();
    expect((await openRun())?.lease_holder).toBe('inst-B');
  });

  it('--take-over con el turno vivo pregunta con el host de A y, si se confirma, lo toma', async () => {
    await openPaperRun(NONE, openDeps(A).value);
    const b = openDeps(B);
    const opened = await openPaperRun({ newRun: false, takeOver: true }, b.value);
    expect(b.confirm).toHaveBeenCalledTimes(1);
    expect(b.confirm.mock.calls[0]?.[0]).toBe('host-A');
    expect(b.confirm.mock.calls[0]?.[1]).toBeInstanceOf(Date);
    expect(opened.started.resumed).toBe(true);
    expect((await openRun())?.lease_holder).toBe('inst-B');
    expect(await runsInDb()).toHaveLength(1);
  });

  it('--take-over cancelado tira "Cancelado: no se tomó el turno" y A conserva el turno', async () => {
    await openPaperRun(NONE, openDeps(A).value);
    const b = openDeps(B);
    b.confirm.mockResolvedValue(false);
    await expect(openPaperRun({ newRun: false, takeOver: true }, b.value)).rejects.toThrow('Cancelado: no se tomó el turno');
    expect((await openRun())?.lease_holder).toBe('inst-A');
  });

  it('--take-over sobre el turno propio o sin corrida no pregunta', async () => {
    const first = openDeps(A);
    await openPaperRun({ newRun: false, takeOver: true }, first.value);
    expect(first.confirm).not.toHaveBeenCalled();
    const own = openDeps(A);
    await openPaperRun({ newRun: false, takeOver: true }, own.value);
    expect(own.confirm).not.toHaveBeenCalled();
    expect(await runsInDb()).toHaveLength(1);
  });

  it('si la confirmación falla (sin terminal) el error se propaga y no se toma nada', async () => {
    await openPaperRun(NONE, openDeps(A).value);
    const b = openDeps(B);
    b.confirm.mockRejectedValue(new Error('la entrada no es una terminal'));
    await expect(openPaperRun({ newRun: false, takeOver: true }, b.value)).rejects.toThrow('terminal');
    expect((await openRun())?.lease_holder).toBe('inst-A');
  });
});

describe('openPaperRun: --new-run', () => {
  it('cierra la corrida abierta y abre otra con el turno', async () => {
    const first = await openPaperRun(NONE, openDeps(A).value);
    const second = await openPaperRun({ newRun: true, takeOver: false }, openDeps(A, { now: () => T0 + 5 * HOUR_MS }).value);
    expect(second.started.resumed).toBe(false);
    expect(second.started.run.id).not.toBe(first.started.run.id);
    expect(second.run.startedAt).toBe(T0 + 6 * HOUR_MS);
    const runs = await runsInDb();
    expect(runs).toHaveLength(2);
    expect(runs[0]?.ended_at).not.toBeNull();
    expect(runs[1]?.ended_at).toBeNull();
    expect(runs[1]?.lease_holder).toBe('inst-A');
  });

  it('sin corrida abierta crea una sola (no deja una cerrada de más)', async () => {
    await openPaperRun({ newRun: true, takeOver: false }, openDeps(A).value);
    const runs = await runsInDb();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.ended_at).toBeNull();
  });

  it('con otra configuración cierra la vieja y abre la nueva con la configuración actual (sin config_changed)', async () => {
    await openPaperRun(NONE, openDeps(A).value);
    const changed: PaperConfig = { ...defaultPaperConfig, lateAfterMs: 999_000 };
    const second = await openPaperRun({ newRun: true, takeOver: false }, openDeps(A, { paper: changed }).value);
    expect(second.started.resumed).toBe(false);
    const row = await t.client.query<{ config: { paper: { lateAfterMs: number } } }>('select config from runs where ended_at is null');
    expect(row.rows[0]?.config.paper.lateAfterMs).toBe(999_000);
  });

  it('con el turno vivo de otra máquina y sin --take-over da lease_held y no cierra la corrida', async () => {
    const first = await openPaperRun(NONE, openDeps(A).value);
    const b = openDeps(B);
    await expect(openPaperRun({ newRun: true, takeOver: false }, b.value)).rejects.toMatchObject({ code: 'lease_held' });
    const runs = await runsInDb();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.id).toBe(first.started.run.id);
    expect(runs[0]?.ended_at).toBeNull();
    expect(runs[0]?.lease_holder).toBe('inst-A');
  });

  it('con el turno vivo de otra máquina y --take-over confirmado cierra la de A y abre otra para B', async () => {
    await openPaperRun(NONE, openDeps(A).value);
    const b = openDeps(B);
    const second = await openPaperRun({ newRun: true, takeOver: true }, b.value);
    expect(b.confirm).toHaveBeenCalledTimes(1);
    expect(second.started.resumed).toBe(false);
    const runs = await runsInDb();
    expect(runs).toHaveLength(2);
    expect(runs[0]?.ended_at).not.toBeNull();
    expect(runs[1]?.lease_holder).toBe('inst-B');
  });

  it('con el turno vivo de otra máquina y --take-over cancelado no cierra nada', async () => {
    await openPaperRun(NONE, openDeps(A).value);
    const b = openDeps(B);
    b.confirm.mockResolvedValue(false);
    await expect(openPaperRun({ newRun: true, takeOver: true }, b.value)).rejects.toThrow('Cancelado');
    const runs = await runsInDb();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.ended_at).toBeNull();
    expect(runs[0]?.lease_holder).toBe('inst-A');
  });

  it('con el turno vencido de otra máquina cierra la corrida y abre otra sin preguntar', async () => {
    await openPaperRun(NONE, openDeps(A).value);
    await expireLease();
    // `lease_until` sale del reloj de Postgres (hoy real): el reloj inyectado tiene que ser el real para compararlo.
    const b = openDeps(B, { now: () => Date.now() });
    await openPaperRun({ newRun: true, takeOver: false }, b.value);
    expect(b.confirm).not.toHaveBeenCalled();
    expect(await runsInDb()).toHaveLength(2);
  });
});

describe('openPaperRun: base que no responde', () => {
  it('espera con reintentos si la base está caída al arrancar y sigue cuando vuelve', async () => {
    const real = bindStore(deps);
    let failures = 2;
    const store = {
      ...real,
      openOrResumeRun: vi.fn((input: Parameters<typeof real.openOrResumeRun>[0]) => {
        if (failures-- > 0) return Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
        return real.openOrResumeRun(input);
      }),
    };
    const { value, logger } = openDeps(A, { store });
    const opened = await openPaperRun(NONE, value);
    expect(opened.started.resumed).toBe(false);
    expect(value.sleep).toHaveBeenCalledTimes(2);
    expect(logger.warn.mock.calls.filter(([, msg]) => msg === 'paper_waiting_db')).toHaveLength(2);
    expect(await runsInDb()).toHaveLength(1);
  });

  it('con la cuota agotada falla enseguida, sin reintentos', async () => {
    const real = bindStore(deps);
    const store = { ...real, openOrResumeRun: vi.fn(() => Promise.reject(Object.assign(new Error('quota'), { code: '53000' }))) };
    const { value } = openDeps(A, { store });
    await expect(openPaperRun(NONE, value)).rejects.toThrow('quota');
    expect(store.openOrResumeRun).toHaveBeenCalledTimes(1);
    expect(value.sleep).not.toHaveBeenCalled();
  });
});

// --- Multi-máquina de punta a punta -------------------------------------------------------------------------------------------------

/** Señal del DCA al cierre de la hora 296; la vela 297 toca el take profit y el resultado sale al cierre de la hora 298. */
const CYCLE: Cycle = { trend: 289, pullback: 6, after: 'tp' };
const SIGNAL_HOUR = 296;
const OUTCOME_HOUR = 298;
const full = rawFrom1h(SYMBOL, cycleBars([CYCLE]));
const hourAt = (n: number): number => T0 + n * HOUR_MS;
const scenarioRun: PaperRun = {
  startedAt: T0,
  symbols: [SYMBOL],
  strategies: ['dca'],
  configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig },
  costs: { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 },
  account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
  regimeConfig: fastRegimeConfig,
  trendConfig: defaultTrendConfig,
};

function fakeData(): Pick<LiveMarketData, 'onCloseReady' | 'rawAt'> & { fire(at: number): void } {
  const listeners: ((at: number, info: CloseInfo) => void)[] = [];
  const upTo = <C extends { openTime: number }>(candles: readonly C[], span: number, at: number): C[] => candles.filter((c) => c.openTime + span <= at);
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

/** Arranca una máquina con `openPaperRun` y le monta el runner con el registro, como hace src/index.ts. */
async function startMachine(lease: typeof A, args: DevArgs = NONE, confirm = true) {
  const open = openDeps(lease);
  open.confirm.mockResolvedValue(confirm);
  const opened = await openPaperRun(args, open.value);
  const store = bindStore(deps);
  const recordCloseEffects = vi.fn(store.recordCloseEffects);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const data = fakeData();
  const notify = vi.fn<(event: NotifyEvent) => Promise<{ messageId: number | null }>>(() => Promise.resolve({ messageId: 7 }));
  const onLeaseLost = vi.fn();
  const clock = { now: hourAt(SIGNAL_HOUR - 3) };
  const runner = createPaperRunner({
    run: scenarioRun,
    data,
    config: defaultPaperConfig,
    logger,
    clock: { now: () => clock.now },
    registry: { store: { ...store, recordCloseEffects }, notify, runId: opened.started.run.id, lease, recorded: opened.started.recorded, onLeaseLost },
  });
  const close = async (h: number): Promise<void> => {
    clock.now = hourAt(h) + 2_000;
    data.fire(hourAt(h));
    await runner.idle();
  };
  return { opened, runner, logger, notify, onLeaseLost, recordCloseEffects, close };
}

const counts = async () =>
  (
    await t.client.query<{ signals: number; outcomes: number; approved: number }>(
      "select (select count(*)::int from signals) as signals, (select count(*)::int from outcomes) as outcomes, (select count(*)::int from signals where status = 'approved') as approved",
    )
  ).rows[0];
const lostLogs = (logger: { error: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn> }) =>
  [logger.info, logger.warn, logger.error].flatMap((fn) => fn.mock.calls as [unknown, string][]).filter(([, msg]) => msg === 'lease_lost');

describe('multi-máquina de punta a punta', () => {
  it('A procesa, B recibe lease_held, B toma el turno, A lo pierde sin escribir y B sigue sin repetir las señales de A', async () => {
    const a = await startMachine(A);
    await a.close(SIGNAL_HOUR - 1);
    await a.close(SIGNAL_HOUR);
    expect(a.notify).toHaveBeenCalledTimes(1);
    expect(await counts()).toMatchObject({ approved: 1, outcomes: 0 });

    // B intenta sin flags: el turno de A está vivo.
    await expect(startMachine(B)).rejects.toMatchObject({ code: 'lease_held' });
    expect((await openRun())?.lease_holder).toBe('inst-A');

    // B toma el turno con confirmación y retoma lo registrado por A.
    const b = await startMachine(B, { newRun: false, takeOver: true });
    expect(b.opened.started.resumed).toBe(true);
    expect(b.opened.started.run.id).toBe(a.opened.started.run.id);
    expect(b.opened.started.recorded.signals).toHaveLength(1);
    expect((await openRun())?.lease_holder).toBe('inst-B');

    // En el cierre siguiente A pierde el turno y no escribe ni avisa nada.
    const writesBefore = a.recordCloseEffects.mock.calls.length;
    const before = await counts();
    await a.close(SIGNAL_HOUR + 1);
    expect(lostLogs(a.logger)).toHaveLength(1);
    expect(a.onLeaseLost).toHaveBeenCalledTimes(1);
    expect(a.recordCloseEffects.mock.calls.length).toBe(writesBefore);
    expect(a.notify).toHaveBeenCalledTimes(1);
    expect(await counts()).toEqual(before);
    expect((await openRun())?.lease_holder).toBe('inst-B');

    // B sigue: no repite la señal de A y avisa el resultado una sola vez.
    for (const h of [SIGNAL_HOUR + 1, OUTCOME_HOUR, OUTCOME_HOUR + 1, OUTCOME_HOUR + 2]) await b.close(h);
    const signalsB = b.notify.mock.calls.map(([event]) => event).filter((event) => event.kind === 'signal');
    const outcomesB = b.notify.mock.calls.map(([event]) => event).filter((event) => event.kind === 'outcome');
    expect(signalsB).toEqual([]);
    expect(outcomesB).toHaveLength(1);
    expect(await counts()).toMatchObject({ approved: 1, outcomes: 1 });
    expect(await runsInDb()).toHaveLength(1);

    // A despierta de nuevo: sigue sin escribir.
    await a.close(OUTCOME_HOUR + 3);
    expect(await counts()).toMatchObject({ approved: 1, outcomes: 1 });
    expect(a.onLeaseLost).toHaveBeenCalledTimes(1);
  });

  it('si B cancela el take-over, A conserva el turno y sigue escribiendo', async () => {
    const a = await startMachine(A);
    await a.close(SIGNAL_HOUR - 1);
    await expect(startMachine(B, { newRun: false, takeOver: true }, false)).rejects.toThrow('Cancelado');
    await a.close(SIGNAL_HOUR);
    expect(a.onLeaseLost).not.toHaveBeenCalled();
    expect(a.notify).toHaveBeenCalledTimes(1);
    expect(await counts()).toMatchObject({ approved: 1 });
  });
});

describe('turno atado a la corrida (B1) y mirar sin tomar (I3)', () => {
  it('A, cuya corrida cerró B con --new-run, recibe lease_lost: no toma el turno de la corrida nueva ni escribe ni avisa', async () => {
    const a = await startMachine(A);
    const b = await startMachine(B, { newRun: true, takeOver: true });
    await bindStore(deps).releaseLease(b.opened.started.run.id, B.holder);
    expect(b.opened.started.run.id).not.toBe(a.opened.started.run.id);

    await a.close(SIGNAL_HOUR - 1);
    await a.close(SIGNAL_HOUR);
    expect(lostLogs(a.logger)).toHaveLength(1);
    expect(a.onLeaseLost).toHaveBeenCalledTimes(1);
    expect(a.recordCloseEffects).not.toHaveBeenCalled();
    expect(a.notify).not.toHaveBeenCalled();
    expect(await counts()).toMatchObject({ signals: 0 });
    expect((await openRun())?.lease_holder).toBeNull();
  });

  it('si la corrida se cierra entre renovar y guardar, recordCloseEffects no escribe y el runner pierde el turno', async () => {
    const a = await startMachine(A);
    await a.close(SIGNAL_HOUR - 1);
    a.recordCloseEffects.mockImplementationOnce(async (runId, effects) => {
      await bindStore(deps).closeRun(runId, new Date());
      return bindStore(deps).recordCloseEffects(runId, effects);
    });
    await a.close(SIGNAL_HOUR);
    expect(lostLogs(a.logger)).toHaveLength(1);
    expect(a.notify).not.toHaveBeenCalled();
    expect(await counts()).toMatchObject({ signals: 0 });
  });

  it('--take-over con la configuración cambiada da config_changed sin tomar el turno ni preguntar', async () => {
    await startMachine(A);
    const changed = openDeps(B, { paper: { ...defaultPaperConfig, lateAfterMs: 999_000 } });
    await expect(openPaperRun({ newRun: false, takeOver: true }, changed.value)).rejects.toMatchObject({ code: 'config_changed' });
    expect(changed.confirm).not.toHaveBeenCalled();
    expect((await openRun())?.lease_holder).toBe('inst-A');
  });

  it('--take-over cancelado no toma el turno', async () => {
    await startMachine(A);
    const b = openDeps(B);
    b.confirm.mockResolvedValue(false);
    await expect(openPaperRun({ newRun: false, takeOver: true }, b.value)).rejects.toThrow('Cancelado');
    expect((await openRun())?.lease_holder).toBe('inst-A');
  });

  it('si falla cargar lo registrado tras tomar el turno, lo devuelve', async () => {
    const b = openDeps(B);
    const real = bindStore(deps);
    b.value.store = { ...real, loadRecorded: () => Promise.reject(new Error('boom')) };
    await expect(openPaperRun(NONE, b.value)).rejects.toThrow('boom');
    expect((await openRun())?.lease_holder).toBeNull();
  });
});

