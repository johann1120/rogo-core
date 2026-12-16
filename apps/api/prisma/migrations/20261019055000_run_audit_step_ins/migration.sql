-- The run audit's step-ins (04-join-any-session, "Audit and run audit"; check set `audit@8`).
--
-- `run_insights.step_ins` holds `steps.stepped_in@1`'s rows — one per step-in on the CR (a person
-- stepping into a running headless step, `steer`, or asking a copy of one, `copy`): the run and its
-- activity, who, how it ended, how long the run took to stop, how long the person talked with the
-- stopped run before carrying it on, whether it was carried on and whether the carried-on run
-- resumed the session. Derived, rebuilt with the audit (`pnpm run-audit:rebuild`), cascaded with it.
--
-- Created in `run_insights` directly (13's map, `master-plan.md:49`: new tables go straight into
-- their domain schema); the audits it hangs off are still `run_audit`'s until 13 moves them, and
-- the foreign key follows them there. `CREATE SCHEMA IF NOT EXISTS`, so this and 13 land in either
-- order.
--
-- Grafana reads them through views only, as `grafana_rogo_ro` (rule.grafana-reads-run-audit-only):
-- `USAGE` on the schema and SELECT on each new view by name below, and nothing else.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "run_insights";

-- CreateTable
CREATE TABLE "run_insights"."step_ins" (
    "audit_id" UUID NOT NULL,
    "step_in_id" TEXT NOT NULL,
    "activity_record_id" TEXT NOT NULL,
    "activity_type" TEXT,
    "phase_id" TEXT,
    "mode" VARCHAR(8) NOT NULL,
    "by" TEXT,
    "outcome" VARCHAR(16),
    "requested_at" TIMESTAMPTZ,
    "stop_wait_ms" INTEGER,
    "chat_ms" BIGINT,
    "carried_on" BOOLEAN NOT NULL DEFAULT false,
    "resumed" BOOLEAN,
    "carry_on_record_id" TEXT,

    CONSTRAINT "step_ins_pkey" PRIMARY KEY ("audit_id","step_in_id")
);

-- AddForeignKey
ALTER TABLE "run_insights"."step_ins" ADD CONSTRAINT "step_ins_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "run_audit"."audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ── The views ────────────────────────────────────────────────────────────────

-- The latest audit's step-ins, with the run's CR.
CREATE VIEW "run_insights"."v_step_ins" AS
SELECT a."id" AS "audit_id",
       a."record_id",
       a."change_request_id",
       a."cr_number",
       a."customer_id",
       a."repository_id",
       a."check_set",
       a."sealed_at",
       a."rebuild",
       s."step_in_id",
       s."activity_record_id",
       s."activity_type",
       s."phase_id",
       s."mode",
       s."by",
       s."outcome",
       s."requested_at",
       s."stop_wait_ms",
       s."chat_ms",
       s."carried_on",
       s."resumed",
       s."carry_on_record_id"
FROM "run_audit"."v_latest_audits" a
JOIN "run_insights"."step_ins" s ON s."audit_id" = a."id";

-- Per week (of the request) and activity type: how many step-ins and copies, the median time a
-- run took to stop, the share of steers carried on, and of those carried on, how many resumed
-- the session. What the Runs dashboard's step-in panel reads.
CREATE VIEW "run_insights"."v_step_in_stats" AS
SELECT date_trunc('week', s."requested_at") AS "week",
       s."activity_type",
       count(*)::int AS "step_ins",
       count(*) FILTER (WHERE s."mode" = 'steer')::int AS "steers",
       count(*) FILTER (WHERE s."mode" = 'copy')::int AS "copies",
       percentile_cont(0.5) WITHIN GROUP (ORDER BY s."stop_wait_ms")
         FILTER (WHERE s."stop_wait_ms" IS NOT NULL) AS "median_stop_wait_ms",
       count(*) FILTER (WHERE s."carried_on")::int AS "carried_on",
       (count(*) FILTER (WHERE s."carried_on")::float8
         / nullif(count(*) FILTER (WHERE s."mode" = 'steer'), 0)) AS "carried_on_share",
       count(*) FILTER (WHERE s."resumed")::int AS "resumed",
       count(*) FILTER (WHERE s."carried_on" AND s."resumed" IS FALSE)::int AS "started_fresh"
FROM "run_insights"."v_step_ins" s
GROUP BY date_trunc('week', s."requested_at"), s."activity_type";

-- ── Grafana's read-only role ─────────────────────────────────────────────────

-- The role exists since 20261005130000_run_audit; created here too, idempotently, so this
-- migration stands on its own in a shadow database.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'grafana_rogo_ro') THEN
    CREATE ROLE "grafana_rogo_ro" NOLOGIN;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;

GRANT USAGE ON SCHEMA "run_insights" TO "grafana_rogo_ro";

GRANT SELECT ON
  "run_insights"."v_step_ins",
  "run_insights"."v_step_in_stats"
TO "grafana_rogo_ro";
