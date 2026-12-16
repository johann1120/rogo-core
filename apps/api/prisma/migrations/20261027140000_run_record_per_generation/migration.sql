-- The run record per generation (_plans/one-redo-always-available.md 1.8). Every redo terminates
-- a change request's workflow and starts its next generation (`cr_state.generation`, 0 for the
-- first run), so a CR can end more than once: fail, be redone, complete. The Run Recorder seals a
-- final record for each run that ends, not one per CR, and the run audit, the CR page's Run audit
-- panel and the Grafana Run audit dashboard read the latest (the highest generation). Earlier
-- final records and their audits stay as they are, queryable through `v_record_audits`.

-- ── The record's generation ──────────────────────────────────────────────────

-- Every record made before this is its CR's first run's. A column added with a default writes no
-- row, so `records_immutable` (a row trigger) is not asked.
ALTER TABLE "run_insights"."records" ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 0;

-- One final record per change request and generation, in place of one per change request.
DROP INDEX "run_insights"."records_one_final_per_cr";
CREATE UNIQUE INDEX "records_one_final_per_cr_generation"
  ON "run_insights"."records"("change_request_id", "generation") WHERE "kind" = 'final';

-- ── The views ────────────────────────────────────────────────────────────────

-- Per record, the audit with the highest set version (what `v_latest_audits` was), with the
-- record's generation: every final record's audit, earlier generations included. An audit whose
-- record is not stored here counts as generation 0.
CREATE VIEW "run_insights"."v_record_audits" AS
SELECT DISTINCT ON (a."record_id")
       a."id",
       a."record_id",
       a."check_set",
       a."set_version",
       a."analysis_id",
       a."rebuild",
       a."change_request_id",
       a."cr_number",
       a."customer_id",
       a."repository_id",
       a."cr_status",
       a."sealed_at",
       a."audited_at",
       a."complete",
       a."blocking_failed",
       a."advisory_failed",
       a."errored",
       a."passed",
       COALESCE(r."generation", 0) AS "generation"
FROM "run_insights"."audits" a
LEFT JOIN "run_insights"."records" r ON r."id" = a."record_id"
ORDER BY a."record_id", a."set_version" DESC;

-- A change request's latest audit: its record's highest set version, of the CR's latest final
-- record only — no final record of the CR has a higher generation. Every view built on this one
-- (checks, findings, numbers, ledgers, attempts, the alerts) reads the latest run with it. A
-- latest record not audited yet leaves its CR out until it is: an earlier run's audit is never
-- shown as the CR's. `generation` is appended, so the columns before it keep their place.
CREATE OR REPLACE VIEW "run_insights"."v_latest_audits" AS
SELECT ra."id",
       ra."record_id",
       ra."check_set",
       ra."set_version",
       ra."analysis_id",
       ra."rebuild",
       ra."change_request_id",
       ra."cr_number",
       ra."customer_id",
       ra."repository_id",
       ra."cr_status",
       ra."sealed_at",
       ra."audited_at",
       ra."complete",
       ra."blocking_failed",
       ra."advisory_failed",
       ra."errored",
       ra."passed",
       ra."generation"
FROM "run_insights"."v_record_audits" ra
WHERE NOT EXISTS (
  SELECT 1 FROM "run_insights"."records" n
  WHERE n."change_request_id" = ra."change_request_id"
    AND n."kind" = 'final'
    AND n."generation" > ra."generation");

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

GRANT SELECT ON "run_insights"."v_record_audits" TO "grafana_rogo_ro";
