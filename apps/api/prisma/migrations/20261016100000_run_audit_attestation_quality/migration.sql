-- The run audit's attestation quality (in-session-doer-validation 10.3; check set `audit@6`).
--
-- `run_audit.attestation_quality` holds `attestation.quality@1`'s rows — per reviewer record and
-- producer (a panel member a reviewer of its own), the obligations it attested, confirmed,
-- confirmed with no reason and disputed, with its confirm rate; and every obligation a panel
-- member disputed and its consolidator confirmed, per panel instance (the consolidator's record),
-- cycle and producer, a provisional verdict later re-run included and marked `superseded`. Read
-- off the attempt records, members included. Derived, rebuilt with the audit
-- (`pnpm run-audit:rebuild`), cascaded with it.
--
-- Grafana reads them through views only, as `grafana_rogo_ro` (rule.grafana-reads-run-audit-only):
-- each new view is granted SELECT by name below, and nothing else is.

-- CreateTable
CREATE TABLE "run_audit"."attestation_quality" (
    "audit_id" UUID NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "key" TEXT NOT NULL,
    "attempt_id" TEXT NOT NULL,
    "activity_type" TEXT NOT NULL,
    "reviewer" TEXT NOT NULL,
    "role" VARCHAR(16) NOT NULL,
    "member_key" VARCHAR(12),
    "panel_record_id" TEXT,
    "step_id" TEXT,
    "cycle" INTEGER,
    "producer" TEXT NOT NULL,
    "obligation_id" TEXT,
    "superseded" BOOLEAN NOT NULL DEFAULT false,
    "person" BOOLEAN NOT NULL DEFAULT false,
    "attested" INTEGER,
    "confirmed" INTEGER,
    "confirmed_no_reason" INTEGER,
    "disputed" INTEGER,
    "confirm_rate" DOUBLE PRECISION,
    "members_disputing" INTEGER,
    "disputed_by" TEXT,
    "reason" TEXT,
    "member_reason" TEXT,

    CONSTRAINT "attestation_quality_pkey" PRIMARY KEY ("audit_id","kind","key")
);

-- AddForeignKey
ALTER TABLE "run_audit"."attestation_quality" ADD CONSTRAINT "attestation_quality_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "run_audit"."audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ── The views ────────────────────────────────────────────────────────────────

-- The latest audit's reviewer rows and divergences.
CREATE VIEW "run_audit"."v_attestation_quality" AS
SELECT a."id" AS "audit_id",
       a."record_id",
       a."change_request_id",
       a."cr_number",
       a."customer_id",
       a."repository_id",
       a."check_set",
       a."sealed_at",
       a."rebuild",
       q."kind",
       q."key",
       q."attempt_id",
       q."activity_type",
       q."reviewer",
       q."role",
       q."member_key",
       q."panel_record_id",
       q."step_id",
       q."cycle",
       q."producer",
       q."obligation_id",
       q."superseded",
       q."person",
       q."attested",
       q."confirmed",
       q."confirmed_no_reason",
       q."disputed",
       q."confirm_rate",
       q."members_disputing",
       q."disputed_by",
       q."reason",
       q."member_reason"
FROM "run_audit"."v_latest_audits" a
JOIN "run_audit"."attestation_quality" q ON q."audit_id" = a."id";

-- Per run and reviewer (the latest audit of each record that has `attestation.quality` rows; a
-- panel member is a reviewer of its own): its verdicts (records) and the provisional ones a re-run
-- replaced, the obligations it attested, confirmed, confirmed with no reason and disputed, its
-- confirm rate and the share of its confirms that gave no reason, and — for a consolidator — the
-- member disputes it confirmed. What the Run audit and Runs dashboards' attestation panels read.
CREATE VIEW "run_audit"."v_attestation_reviewer_stats" AS
WITH "reviewers" AS (
  SELECT q."audit_id",
         q."record_id",
         q."change_request_id",
         q."cr_number",
         q."customer_id",
         q."repository_id",
         q."check_set",
         q."sealed_at",
         q."rebuild",
         q."activity_type",
         q."reviewer",
         q."role",
         q."member_key",
         count(DISTINCT q."attempt_id")::int AS "verdicts",
         count(DISTINCT q."attempt_id") FILTER (WHERE q."superseded")::int AS "superseded_verdicts",
         coalesce(sum(q."attested"), 0)::int AS "attested",
         coalesce(sum(q."confirmed"), 0)::int AS "confirmed",
         coalesce(sum(q."confirmed_no_reason"), 0)::int AS "confirmed_no_reason",
         coalesce(sum(q."disputed"), 0)::int AS "disputed"
  FROM "run_audit"."v_attestation_quality" q
  WHERE q."kind" = 'reviewer'
  GROUP BY q."audit_id", q."record_id", q."change_request_id", q."cr_number", q."customer_id",
           q."repository_id", q."check_set", q."sealed_at", q."rebuild", q."activity_type",
           q."reviewer", q."role", q."member_key"
),
"divergences" AS (
  SELECT q."audit_id",
         q."reviewer",
         count(*)::int AS "divergences",
         count(*) FILTER (WHERE q."superseded")::int AS "divergences_superseded"
  FROM "run_audit"."v_attestation_quality" q
  WHERE q."kind" = 'divergence'
  GROUP BY q."audit_id", q."reviewer"
)
SELECT r."audit_id",
       r."record_id",
       r."change_request_id",
       r."cr_number",
       r."customer_id",
       r."repository_id",
       r."check_set",
       r."sealed_at",
       r."rebuild",
       r."activity_type",
       r."reviewer",
       r."role",
       r."member_key",
       r."verdicts",
       r."superseded_verdicts",
       r."attested",
       r."confirmed",
       r."confirmed_no_reason",
       r."disputed",
       (r."confirmed"::float8 / nullif(r."attested", 0)) AS "confirm_rate",
       (r."confirmed_no_reason"::float8 / nullif(r."confirmed", 0)) AS "no_reason_rate",
       coalesce(d."divergences", 0)::int AS "divergences",
       coalesce(d."divergences_superseded", 0)::int AS "divergences_superseded"
FROM "reviewers" r
LEFT JOIN "divergences" d ON d."audit_id" = r."audit_id" AND d."reviewer" = r."reviewer";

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

GRANT SELECT ON
  "run_audit"."v_attestation_quality",
  "run_audit"."v_attestation_reviewer_stats"
TO "grafana_rogo_ro";
