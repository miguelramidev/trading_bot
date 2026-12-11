// Esquema de Drizzle del registro del modo papel (TB-14, diseño TB-35): corridas, señales, decisiones del CEO y resultados.
// Montos y precios son numeric (en TypeScript, number); porcentajes como fracción; fechas timestamptz en UTC.
// Las claves únicas hacen idempotente el registro: ON CONFLICT DO NOTHING RETURNING no devuelve fila en un duplicado.
import { sql } from 'drizzle-orm';
import {
  bigint,
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => numeric(name, { mode: 'number' });

/** Check de que un numeric es finito: ni NaN ni ±Infinity (null pasa; el NOT NULL lo decide la columna). */
const finite = (name: string, column: AnyPgColumn) =>
  check(
    name,
    sql`${column} is null or (${column} <> 'NaN'::numeric and ${column} > '-Infinity'::numeric and ${column} < 'Infinity'::numeric)`,
  );

/** Corridas: período continuo con una configuración fija. Una sola abierta por modo. */
export const runs = pgTable(
  'runs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    mode: text('mode').notNull(),
    startedAt: timestamptz('started_at').notNull(),
    endedAt: timestamptz('ended_at'),
    configHash: text('config_hash').notNull(),
    config: jsonb('config').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    // Turno de la corrida (TB-38): una sola máquina escribe a la vez. Nulos = nadie lo tiene (filas anteriores o liberado).
    leaseHolder: text('lease_holder'), // id de instancia que genera el bot al arrancar
    leaseHost: text('lease_host'), // nombre de la máquina, para mostrarlo
    leaseUntil: timestamptz('lease_until'), // vence solo si no se renueva
  },
  (t) => [
    check('runs_mode_check', sql`${t.mode} in ('paper', 'live')`),
    uniqueIndex('runs_one_open_per_mode').on(t.mode).where(sql`${t.endedAt} is null`),
    check(
      'runs_lease_all_or_none',
      sql`(${t.leaseHolder} is null) = (${t.leaseUntil} is null) and (${t.leaseHolder} is null) = (${t.leaseHost} is null)`,
    ),
  ],
);

/** Toda señal emitida, aprobada o rechazada. Clave única: (corrida, par, estrategia, cierre T). */
export const signals = pgTable(
  'signals',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    runId: bigint('run_id', { mode: 'number' })
      .notNull()
      .references(() => runs.id, { onDelete: 'restrict' }),
    symbol: text('symbol').notNull(),
    strategy: text('strategy').notNull(),
    decidedAt: timestamptz('decided_at').notNull(),
    status: text('status').notNull(),
    rejectCode: text('reject_code'),
    rejectReason: text('reject_reason'),
    side: text('side'),
    regime: text('regime'),
    dailyTrend: text('daily_trend').notNull(),
    decisionPrice: money('decision_price').notNull(),
    plan: jsonb('plan'),
    summary: jsonb('summary'),
    maxLossUsdt: money('max_loss_usdt'),
    late: boolean('late').notNull().default(false),
    notifiedAt: timestamptz('notified_at'),
    telegramMessageId: bigint('telegram_message_id', { mode: 'number' }),
    notifyError: text('notify_error'),
    closeAlertAt: timestamptz('close_alert_at'),
    closeAlertSentAt: timestamptz('close_alert_sent_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('signals_run_symbol_strategy_decided_at_key').on(t.runId, t.symbol, t.strategy, t.decidedAt),
    check('signals_strategy_check', sql`${t.strategy} in ('dca', 'grid', 'breakout')`),
    check(
      'signals_status_check',
      sql`${t.status} in ('approved', 'strategy_rejected', 'risk_rejected', 'skipped_gap')`,
    ),
    // Las rechazadas por la estrategia o por risk/ llevan código y motivo; las aprobadas y los huecos no.
    check(
      'signals_reject_fields_check',
      sql`(${t.status} in ('approved', 'skipped_gap') and ${t.rejectCode} is null and ${t.rejectReason} is null)
        or (${t.status} in ('strategy_rejected', 'risk_rejected') and ${t.rejectCode} is not null and ${t.rejectReason} is not null)`,
    ),
    check('signals_side_check', sql`${t.side} is null or ${t.side} in ('long', 'short', 'neutral')`),
    check('signals_decision_price_check', sql`${t.decisionPrice} > 0`),
    finite('signals_decision_price_finite_check', t.decisionPrice),
    finite('signals_max_loss_usdt_finite_check', t.maxLossUsdt),
  ],
);

/** Lo que marca el CEO: solo se agregan filas. La marca vigente es la última taken/ignored; el precio, el último entry_price. */
export const decisions = pgTable(
  'decisions',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    signalId: bigint('signal_id', { mode: 'number' })
      .notNull()
      .references(() => signals.id, { onDelete: 'restrict' }),
    kind: text('kind').notNull(),
    declaredPrice: money('declared_price'),
    markedAt: timestamptz('marked_at').notNull(),
    telegramUpdateId: bigint('telegram_update_id', { mode: 'number' }).notNull(),
  },
  (t) => [
    uniqueIndex('decisions_telegram_update_id_key').on(t.telegramUpdateId),
    index('decisions_signal_id_idx').on(t.signalId),
    finite('decisions_declared_price_finite_check', t.declaredPrice),
    check('decisions_kind_check', sql`${t.kind} in ('taken', 'ignored', 'entry_price')`),
    // El precio declarado va si y solo si la marca es entry_price.
    check(
      'decisions_declared_price_check',
      sql`(${t.kind} = 'entry_price' and ${t.declaredPrice} is not null and ${t.declaredPrice} > 0)
        or (${t.kind} <> 'entry_price' and ${t.declaredPrice} is null)`,
    ),
  ],
);

/** Cómo terminó cada señal aprobada en la simulación. Uno por señal. */
export const outcomes = pgTable(
  'outcomes',
  {
    signalId: bigint('signal_id', { mode: 'number' })
      .primaryKey()
      .references(() => signals.id, { onDelete: 'restrict' }),
    status: text('status').notNull(),
    source: text('source').notNull(),
    openedAt: timestamptz('opened_at'),
    entryPrice: money('entry_price'),
    closedAt: timestamptz('closed_at'),
    exitReason: text('exit_reason'),
    exitPrice: money('exit_price'),
    filledOrders: integer('filled_orders'),
    totalOrders: integer('total_orders'),
    capitalAtOpen: money('capital_at_open'),
    riskUsdt: money('risk_usdt'),
    grossPnlUsdt: money('gross_pnl_usdt'),
    feesUsdt: money('fees_usdt'),
    fundingUsdt: money('funding_usdt'),
    netPnlUsdt: money('net_pnl_usdt'),
    notifiedAt: timestamptz('notified_at'),
    notifyError: text('notify_error'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('outcomes_status_check', sql`${t.status} in ('closed', 'not_opened')`),
    check('outcomes_source_check', sql`${t.source} in ('simulated', 'declared')`),
    check(
      'outcomes_exit_reason_check',
      sql`${t.exitReason} is null or ${t.exitReason} in ('take_profit', 'stop', 'liquidation', 'close_signal', 'stop_bottom', 'stop_top', 'out_of_range', 'adx_trend', 'end_of_data')`,
    ),
    // Un resultado cerrado tiene apertura, cierre, motivo, precios, riesgo, capital y todos los montos.
    check(
      'outcomes_closed_fields_check',
      sql`${t.status} <> 'closed' or (${t.openedAt} is not null and ${t.entryPrice} is not null
        and ${t.closedAt} is not null and ${t.exitReason} is not null and ${t.exitPrice} is not null
        and ${t.netPnlUsdt} is not null and ${t.grossPnlUsdt} is not null and ${t.feesUsdt} is not null
        and ${t.fundingUsdt} is not null and ${t.riskUsdt} is not null and ${t.capitalAtOpen} is not null)`,
    ),
    finite('outcomes_entry_price_finite_check', t.entryPrice),
    finite('outcomes_exit_price_finite_check', t.exitPrice),
    finite('outcomes_capital_at_open_finite_check', t.capitalAtOpen),
    finite('outcomes_risk_usdt_finite_check', t.riskUsdt),
    finite('outcomes_gross_pnl_usdt_finite_check', t.grossPnlUsdt),
    finite('outcomes_fees_usdt_finite_check', t.feesUsdt),
    finite('outcomes_funding_usdt_finite_check', t.fundingUsdt),
    finite('outcomes_net_pnl_usdt_finite_check', t.netPnlUsdt),
  ],
);
