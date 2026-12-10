// Registro del modo papel en Postgres (TB-14, diseño TB-35): abrir o retomar la corrida, cargar lo registrado,
// guardar los efectos de un cierre en una transacción corta, registrar decisiones del CEO y marcar envíos.
// Toda escritura es idempotente (clave única + ON CONFLICT DO NOTHING) y devuelve solo lo que se insertó de verdad.
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { ExitReason } from '../backtest/types.js';
import type { Db, DbHandle } from '../db/client.js';
import type { MetricsStrategy } from '../metrics/index.js';
import type { Regime } from '../regime/index.js';
import type { DailyTrendReading } from '../strategies/dca/index.js';
import { decisions, outcomes, runs, signals } from '../db/schema.js';

/** Lo que `store` necesita de la base: `db` de Drizzle y `run` (reintento y registro de errores). */
export type StoreDeps = Pick<DbHandle, 'db' | 'run'>;

/** Corrida tal como está en la base. */
export type RunRow = typeof runs.$inferSelect;
/** Señal tal como está en la base. */
export type SignalRow = typeof signals.$inferSelect;
/** Decisión del CEO tal como está en la base. */
export type DecisionRow = typeof decisions.$inferSelect;
/** Resultado de una señal tal como está en la base. */
export type OutcomeRow = typeof outcomes.$inferSelect;

/** Clave natural de una señal dentro de una corrida. `decidedAt` es T, el fin exacto de la vela de 1h. */
export interface SignalKey {
  symbol: string;
  strategy: MetricsStrategy;
  decidedAt: Date;
}

/** Cómo terminó la evaluación de la señal (los `status` de la tabla `signals`). */
export type SignalStatus = 'approved' | 'strategy_rejected' | 'risk_rejected' | 'skipped_gap';

/** Señal nueva: la clave y los datos de la decisión; el envío y las marcas las pone `store`. */
export type NewSignal = Omit<
  typeof signals.$inferInsert,
  | 'id'
  | 'runId'
  | 'createdAt'
  | 'notifiedAt'
  | 'telegramMessageId'
  | 'notifyError'
  | 'closeAlertAt'
  | 'closeAlertSentAt'
  | 'strategy'
  | 'status'
  | 'side'
  | 'regime'
  | 'dailyTrend'
> & {
  strategy: MetricsStrategy;
  status: SignalStatus;
  side?: 'long' | 'short' | 'neutral' | null;
  /** Régimen confirmado de 4h en T; `null` si el par aún no tenía lectura. */
  regime: Regime | null;
  dailyTrend: DailyTrendReading;
};

/** Resultado nuevo de una señal, identificada por su clave (puede ser una señal insertada en este mismo cierre). */
export type NewOutcome = { signal: SignalKey; source: 'simulated' | 'declared' } & (
  | {
      status: 'closed';
      openedAt: Date;
      entryPrice: number;
      closedAt: Date;
      exitReason: ExitReason;
      exitPrice: number;
      capitalAtOpen: number;
      riskUsdt: number;
      grossPnlUsdt: number;
      feesUsdt: number;
      fundingUsdt: number;
      netPnlUsdt: number;
      filledOrders?: number | null;
      totalOrders?: number | null;
    }
  | { status: 'not_opened' }
);

/** Aviso de cierre recomendado ya enviado (o por enviar) para una señal. */
export interface CloseAlertMark {
  signal: SignalKey;
  at: Date;
}

/** Efectos de un cierre T, calculados por `reconcile`. */
export interface CloseEffects {
  signals: NewSignal[];
  outcomes: NewOutcome[];
  closeAlerts: CloseAlertMark[];
}

/** Lo que de verdad se insertó o marcó: es lo único que se manda a Telegram. */
export interface AppliedEffects {
  signals: SignalRow[];
  /** `signalId` de cada resultado insertado. */
  outcomes: OutcomeRow[];
  /** Señales cuya marca `close_alert_at` se escribió ahora (antes estaba vacía). */
  closeAlerts: SignalRow[];
}

/** Datos para abrir una corrida. */
export interface OpenRunInput {
  mode: 'paper' | 'live';
  configHash: string;
  config: unknown;
  startedAt: Date;
}

/** Resultado de abrir o retomar: nunca tira error por una configuración distinta. */
export type OpenRunResult =
  | { kind: 'opened'; run: RunRow }
  | { kind: 'resumed'; run: RunRow }
  | { kind: 'config_changed'; run: RunRow };

/** Lo ya registrado de una corrida, para que `reconcile` sepa qué existe. */
export interface RecordedRun {
  signals: SignalRow[];
  decisions: DecisionRow[];
  outcomes: OutcomeRow[];
}

/** Decisión nueva del CEO. `declaredPrice` va solo con `kind: 'entry_price'` (lo exige el esquema). */
export type NewDecision = Omit<typeof decisions.$inferInsert, 'id'>;

const keyOf = (k: { symbol: string; strategy: string; decidedAt: Date }): string => `${k.symbol}|${k.strategy}|${k.decidedAt.getTime()}`;

/** Corrida abierta del modo, si hay. */
async function readOpenRun(db: Db, mode: string): Promise<RunRow | undefined> {
  const rows = await db
    .select()
    .from(runs)
    .where(and(eq(runs.mode, mode), isNull(runs.endedAt)))
    .limit(1);
  return rows[0];
}

/**
 * Abre la corrida del modo o retoma la abierta. Sin carreras: inserta con `ON CONFLICT DO NOTHING`
 * (el índice único parcial deja una sola abierta por modo) y después lee la abierta.
 * Hash distinto en la abierta: devuelve `config_changed` con esa corrida, sin tocar nada.
 */
export async function openOrResumeRun({ db, run }: StoreDeps, input: OpenRunInput): Promise<OpenRunResult> {
  return run(async () => {
    const inserted = await db.insert(runs).values(input).onConflictDoNothing().returning();
    if (inserted[0]) return { kind: 'opened', run: inserted[0] };
    const open = await readOpenRun(db, input.mode);
    if (!open) throw new Error(`No hay corrida abierta del modo ${input.mode} tras un conflicto de inserción`);
    return { kind: open.configHash === input.configHash ? 'resumed' : 'config_changed', run: open };
  });
}

/** Cierra la corrida (`ended_at`). Devuelve `false` si ya estaba cerrada o no existe. */
export async function closeRun({ db, run }: StoreDeps, runId: number, endedAt: Date): Promise<boolean> {
  return run(async () => {
    const closed = await db
      .update(runs)
      .set({ endedAt })
      .where(and(eq(runs.id, runId), isNull(runs.endedAt)))
      .returning({ id: runs.id });
    return closed.length > 0;
  });
}

/** Carga lo registrado de la corrida: una consulta por tabla, en orden de creación. */
export async function loadRecorded({ db, run }: StoreDeps, runId: number): Promise<RecordedRun> {
  return run(async () => {
    const signalRows = await db.select().from(signals).where(eq(signals.runId, runId)).orderBy(asc(signals.id));
    const decisionRows = await db
      .select({ decision: decisions })
      .from(decisions)
      .innerJoin(signals, eq(decisions.signalId, signals.id))
      .where(eq(signals.runId, runId))
      .orderBy(asc(decisions.id));
    const outcomeRows = await db
      .select({ outcome: outcomes })
      .from(outcomes)
      .innerJoin(signals, eq(outcomes.signalId, signals.id))
      .where(eq(signals.runId, runId));
    return {
      signals: signalRows,
      decisions: decisionRows.map((r) => r.decision),
      outcomes: outcomeRows.map((r) => r.outcome),
    };
  });
}

/**
 * Guarda los efectos de un cierre en UNA transacción corta, con `ON CONFLICT DO NOTHING RETURNING`.
 * Devuelve solo lo que se insertó (o se marcó) de verdad: lo repetido ya se había registrado y mandado.
 * Sin nada que guardar no abre transacción ni toca la base.
 * @throws Error si un resultado o aviso nombra una señal que no existe en la corrida (revierte todo).
 */
export async function recordCloseEffects(
  { db, run }: StoreDeps,
  runId: number,
  effects: CloseEffects,
): Promise<AppliedEffects> {
  const nothing = effects.signals.length + effects.outcomes.length + effects.closeAlerts.length === 0;
  if (nothing) return { signals: [], outcomes: [], closeAlerts: [] };

  return run(() =>
    db.transaction(async (tx) => {
      const newSignals =
        effects.signals.length === 0
          ? []
          : await tx
              .insert(signals)
              .values(effects.signals.map((s) => ({ ...s, runId })))
              .onConflictDoNothing()
              .returning();

      // Los resultados y avisos apuntan a señales por su clave: se resuelven a id dentro de la misma transacción.
      const refs = [...effects.outcomes.map((o) => o.signal), ...effects.closeAlerts.map((c) => c.signal)];
      const idByKey = new Map<string, number>();
      if (refs.length > 0) {
        const known = await tx
          .select({ id: signals.id, symbol: signals.symbol, strategy: signals.strategy, decidedAt: signals.decidedAt })
          .from(signals)
          .where(and(eq(signals.runId, runId), inArray(signals.decidedAt, refs.map((r) => r.decidedAt))));
        for (const row of known) idByKey.set(keyOf(row), row.id);
      }
      const idOf = (key: SignalKey): number => {
        const id = idByKey.get(keyOf(key));
        if (id === undefined) {
          throw new Error(`Señal inexistente en la corrida ${runId}: ${key.symbol} ${key.strategy} ${key.decidedAt.toISOString()}`);
        }
        return id;
      };

      const newOutcomes =
        effects.outcomes.length === 0
          ? []
          : await tx
              .insert(outcomes)
              .values(effects.outcomes.map(({ signal, ...rest }) => ({ ...rest, signalId: idOf(signal) })))
              .onConflictDoNothing()
              .returning();

      const markedSignals: SignalRow[] = [];
      for (const mark of effects.closeAlerts) {
        const marked = await tx
          .update(signals)
          .set({ closeAlertAt: mark.at })
          .where(and(eq(signals.id, idOf(mark.signal)), isNull(signals.closeAlertAt)))
          .returning();
        markedSignals.push(...marked);
      }

      return { signals: newSignals, outcomes: newOutcomes, closeAlerts: markedSignals };
    }),
  );
}

/**
 * Registra una decisión del CEO. `telegram_update_id` es único: un update repetido devuelve
 * `{ inserted: false }` y no escribe. La marca vigente de una señal es la última (la de mayor `id`).
 */
export async function recordDecision(
  { db, run }: StoreDeps,
  decision: NewDecision,
): Promise<{ inserted: boolean; decision?: DecisionRow }> {
  return run(async () => {
    const rows = await db.insert(decisions).values(decision).onConflictDoNothing().returning();
    return rows[0] ? { inserted: true, decision: rows[0] } : { inserted: false };
  });
}

/** Marca el envío de la señal (cuándo salió y el id del mensaje) y limpia el error. No pisa un envío anterior: devuelve `false` si ya estaba marcada. */
export async function markNotified(
  { db, run }: StoreDeps,
  signalId: number,
  sent: { at: Date; telegramMessageId: number },
): Promise<boolean> {
  return run(async () => {
    const rows = await db
      .update(signals)
      .set({ notifiedAt: sent.at, telegramMessageId: sent.telegramMessageId, notifyError: null })
      .where(and(eq(signals.id, signalId), isNull(signals.notifiedAt)))
      .returning({ id: signals.id });
    return rows.length > 0;
  });
}

/** Anota el último error de envío de la señal (el mensaje del error, nunca la petición ni el token). No toca una ya enviada. */
export async function markNotifyError({ db, run }: StoreDeps, signalId: number, error: string): Promise<void> {
  await run(() =>
    db
      .update(signals)
      .set({ notifyError: error })
      .where(and(eq(signals.id, signalId), isNull(signals.notifiedAt))),
  );
}

/** Marca el envío del aviso de cierre recomendado (`close_alert_sent_at`). Devuelve `false` si ya estaba marcado. */
export async function markCloseAlertSent({ db, run }: StoreDeps, signalId: number, at: Date): Promise<boolean> {
  return run(async () => {
    const rows = await db
      .update(signals)
      .set({ closeAlertSentAt: at })
      .where(and(eq(signals.id, signalId), isNull(signals.closeAlertSentAt)))
      .returning({ id: signals.id });
    return rows.length > 0;
  });
}

/** Marca el envío del aviso de resultado (`outcomes.notified_at`) y limpia el error. Devuelve `false` si ya estaba marcado. */
export async function markOutcomeNotified({ db, run }: StoreDeps, signalId: number, at: Date): Promise<boolean> {
  return run(async () => {
    const rows = await db
      .update(outcomes)
      .set({ notifiedAt: at, notifyError: null })
      .where(and(eq(outcomes.signalId, signalId), isNull(outcomes.notifiedAt)))
      .returning({ id: outcomes.signalId });
    return rows.length > 0;
  });
}

/** Anota el último error de envío del aviso de resultado. No toca uno ya enviado. */
export async function markOutcomeNotifyError({ db, run }: StoreDeps, signalId: number, error: string): Promise<void> {
  await run(() =>
    db
      .update(outcomes)
      .set({ notifyError: error })
      .where(and(eq(outcomes.signalId, signalId), isNull(outcomes.notifiedAt))),
  );
}

/** Señales aprobadas de la corrida que todavía no se mandaron, en orden de decisión: son los reintentos al arrancar. */
export async function listPendingNotifications({ db, run }: StoreDeps, runId: number): Promise<SignalRow[]> {
  return run(() =>
    db
      .select()
      .from(signals)
      .where(and(eq(signals.runId, runId), eq(signals.status, 'approved'), isNull(signals.notifiedAt)))
      .orderBy(asc(signals.decidedAt), asc(signals.id)),
  );
}

/** Señales con aviso de cierre decidido (`close_alert_at`) y todavía sin enviar (`close_alert_sent_at` nulo). */
export async function listPendingCloseAlerts({ db, run }: StoreDeps, runId: number): Promise<SignalRow[]> {
  return run(() =>
    db
      .select()
      .from(signals)
      .where(and(eq(signals.runId, runId), isNotNull(signals.closeAlertAt), isNull(signals.closeAlertSentAt)))
      .orderBy(asc(signals.closeAlertAt), asc(signals.id)),
  );
}

/** Resultados de la corrida todavía sin avisar, con su señal (para responder al mensaje y armar el texto). */
export async function listPendingOutcomes(
  { db, run }: StoreDeps,
  runId: number,
): Promise<{ outcome: OutcomeRow; signal: SignalRow }[]> {
  return run(() =>
    db
      .select({ outcome: outcomes, signal: signals })
      .from(outcomes)
      .innerJoin(signals, eq(outcomes.signalId, signals.id))
      .where(and(eq(signals.runId, runId), isNull(outcomes.notifiedAt)))
      .orderBy(asc(outcomes.closedAt), asc(outcomes.signalId)),
  );
}
