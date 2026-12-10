CREATE TABLE "decisions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "decisions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"signal_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"declared_price" numeric,
	"marked_at" timestamp with time zone NOT NULL,
	"telegram_update_id" bigint NOT NULL,
	CONSTRAINT "decisions_declared_price_finite_check" CHECK ("decisions"."declared_price" is null or ("decisions"."declared_price" <> 'NaN'::numeric and "decisions"."declared_price" > '-Infinity'::numeric and "decisions"."declared_price" < 'Infinity'::numeric)),
	CONSTRAINT "decisions_kind_check" CHECK ("decisions"."kind" in ('taken', 'ignored', 'entry_price')),
	CONSTRAINT "decisions_declared_price_check" CHECK (("decisions"."kind" = 'entry_price' and "decisions"."declared_price" is not null and "decisions"."declared_price" > 0)
        or ("decisions"."kind" <> 'entry_price' and "decisions"."declared_price" is null))
);
--> statement-breakpoint
CREATE TABLE "outcomes" (
	"signal_id" bigint PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"opened_at" timestamp with time zone,
	"entry_price" numeric,
	"closed_at" timestamp with time zone,
	"exit_reason" text,
	"exit_price" numeric,
	"filled_orders" integer,
	"total_orders" integer,
	"capital_at_open" numeric,
	"risk_usdt" numeric,
	"gross_pnl_usdt" numeric,
	"fees_usdt" numeric,
	"funding_usdt" numeric,
	"net_pnl_usdt" numeric,
	"notified_at" timestamp with time zone,
	"notify_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outcomes_status_check" CHECK ("outcomes"."status" in ('closed', 'not_opened')),
	CONSTRAINT "outcomes_source_check" CHECK ("outcomes"."source" in ('simulated', 'declared')),
	CONSTRAINT "outcomes_exit_reason_check" CHECK ("outcomes"."exit_reason" is null or "outcomes"."exit_reason" in ('take_profit', 'stop', 'liquidation', 'close_signal', 'stop_bottom', 'stop_top', 'out_of_range', 'adx_trend', 'end_of_data')),
	CONSTRAINT "outcomes_closed_fields_check" CHECK ("outcomes"."status" <> 'closed' or ("outcomes"."opened_at" is not null and "outcomes"."entry_price" is not null
        and "outcomes"."closed_at" is not null and "outcomes"."exit_reason" is not null and "outcomes"."exit_price" is not null
        and "outcomes"."net_pnl_usdt" is not null and "outcomes"."gross_pnl_usdt" is not null and "outcomes"."fees_usdt" is not null
        and "outcomes"."funding_usdt" is not null and "outcomes"."risk_usdt" is not null and "outcomes"."capital_at_open" is not null)),
	CONSTRAINT "outcomes_entry_price_finite_check" CHECK ("outcomes"."entry_price" is null or ("outcomes"."entry_price" <> 'NaN'::numeric and "outcomes"."entry_price" > '-Infinity'::numeric and "outcomes"."entry_price" < 'Infinity'::numeric)),
	CONSTRAINT "outcomes_exit_price_finite_check" CHECK ("outcomes"."exit_price" is null or ("outcomes"."exit_price" <> 'NaN'::numeric and "outcomes"."exit_price" > '-Infinity'::numeric and "outcomes"."exit_price" < 'Infinity'::numeric)),
	CONSTRAINT "outcomes_capital_at_open_finite_check" CHECK ("outcomes"."capital_at_open" is null or ("outcomes"."capital_at_open" <> 'NaN'::numeric and "outcomes"."capital_at_open" > '-Infinity'::numeric and "outcomes"."capital_at_open" < 'Infinity'::numeric)),
	CONSTRAINT "outcomes_risk_usdt_finite_check" CHECK ("outcomes"."risk_usdt" is null or ("outcomes"."risk_usdt" <> 'NaN'::numeric and "outcomes"."risk_usdt" > '-Infinity'::numeric and "outcomes"."risk_usdt" < 'Infinity'::numeric)),
	CONSTRAINT "outcomes_gross_pnl_usdt_finite_check" CHECK ("outcomes"."gross_pnl_usdt" is null or ("outcomes"."gross_pnl_usdt" <> 'NaN'::numeric and "outcomes"."gross_pnl_usdt" > '-Infinity'::numeric and "outcomes"."gross_pnl_usdt" < 'Infinity'::numeric)),
	CONSTRAINT "outcomes_fees_usdt_finite_check" CHECK ("outcomes"."fees_usdt" is null or ("outcomes"."fees_usdt" <> 'NaN'::numeric and "outcomes"."fees_usdt" > '-Infinity'::numeric and "outcomes"."fees_usdt" < 'Infinity'::numeric)),
	CONSTRAINT "outcomes_funding_usdt_finite_check" CHECK ("outcomes"."funding_usdt" is null or ("outcomes"."funding_usdt" <> 'NaN'::numeric and "outcomes"."funding_usdt" > '-Infinity'::numeric and "outcomes"."funding_usdt" < 'Infinity'::numeric)),
	CONSTRAINT "outcomes_net_pnl_usdt_finite_check" CHECK ("outcomes"."net_pnl_usdt" is null or ("outcomes"."net_pnl_usdt" <> 'NaN'::numeric and "outcomes"."net_pnl_usdt" > '-Infinity'::numeric and "outcomes"."net_pnl_usdt" < 'Infinity'::numeric))
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"mode" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"config_hash" text NOT NULL,
	"config" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runs_mode_check" CHECK ("runs"."mode" in ('paper', 'live'))
);
--> statement-breakpoint
CREATE TABLE "signals" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "signals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint NOT NULL,
	"symbol" text NOT NULL,
	"strategy" text NOT NULL,
	"decided_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"reject_code" text,
	"reject_reason" text,
	"side" text,
	"regime" text,
	"daily_trend" text NOT NULL,
	"decision_price" numeric NOT NULL,
	"plan" jsonb,
	"summary" jsonb,
	"max_loss_usdt" numeric,
	"late" boolean DEFAULT false NOT NULL,
	"notified_at" timestamp with time zone,
	"telegram_message_id" bigint,
	"notify_error" text,
	"close_alert_at" timestamp with time zone,
	"close_alert_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signals_strategy_check" CHECK ("signals"."strategy" in ('dca', 'grid', 'breakout')),
	CONSTRAINT "signals_status_check" CHECK ("signals"."status" in ('approved', 'strategy_rejected', 'risk_rejected', 'skipped_gap')),
	CONSTRAINT "signals_reject_fields_check" CHECK (("signals"."status" in ('approved', 'skipped_gap') and "signals"."reject_code" is null and "signals"."reject_reason" is null)
        or ("signals"."status" in ('strategy_rejected', 'risk_rejected') and "signals"."reject_code" is not null and "signals"."reject_reason" is not null)),
	CONSTRAINT "signals_side_check" CHECK ("signals"."side" is null or "signals"."side" in ('long', 'short', 'neutral')),
	CONSTRAINT "signals_decision_price_check" CHECK ("signals"."decision_price" > 0),
	CONSTRAINT "signals_decision_price_finite_check" CHECK ("signals"."decision_price" is null or ("signals"."decision_price" <> 'NaN'::numeric and "signals"."decision_price" > '-Infinity'::numeric and "signals"."decision_price" < 'Infinity'::numeric)),
	CONSTRAINT "signals_max_loss_usdt_finite_check" CHECK ("signals"."max_loss_usdt" is null or ("signals"."max_loss_usdt" <> 'NaN'::numeric and "signals"."max_loss_usdt" > '-Infinity'::numeric and "signals"."max_loss_usdt" < 'Infinity'::numeric))
);
--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_signal_id_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outcomes" ADD CONSTRAINT "outcomes_signal_id_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signals" ADD CONSTRAINT "signals_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "decisions_telegram_update_id_key" ON "decisions" USING btree ("telegram_update_id");--> statement-breakpoint
CREATE INDEX "decisions_signal_id_idx" ON "decisions" USING btree ("signal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "runs_one_open_per_mode" ON "runs" USING btree ("mode") WHERE "runs"."ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "signals_run_symbol_strategy_decided_at_key" ON "signals" USING btree ("run_id","symbol","strategy","decided_at");