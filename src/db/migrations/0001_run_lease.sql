-- TB-38: turno de la corrida (lease_holder, lease_host, lease_until) para que el bot corra desde varias máquinas.
-- Riesgo bajo: tres columnas nulas (sin reescribir la tabla en Postgres 16) y un CHECK sobre una tabla de pocas filas.
-- Las filas existentes quedan con el turno nulo, que cumple el CHECK. Reversa manual: DROP CONSTRAINT runs_lease_all_or_none y DROP COLUMN de las tres.
ALTER TABLE "runs" ADD COLUMN "lease_holder" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "lease_host" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_lease_all_or_none" CHECK (("runs"."lease_holder" is null) = ("runs"."lease_until" is null) and ("runs"."lease_holder" is null) = ("runs"."lease_host" is null));