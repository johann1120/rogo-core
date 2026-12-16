-- The run audit at obligation granularity, and the coverage gauge (design-review-convergence 7.9,
-- 7.10; check set `audit@4`).
--
-- `run_audit.obligation_ledger` holds `run.obligation_ledger@1`'s rows — every obligation × step ×
-- attempt: a doer's list item by item with its answer, each review's attestation of it, and on a
-- producer's last attempt where the obligation stood when the run sealed. `run_audit.coverage`
-- holds `run.coverage@1`'s rows — the areas and files a change touched with the obligations scoped
-- to each, and the review findings no obligation covers. Derived, rebuilt with the audit
-- (`pnpm run-audit:rebuild`), cascaded with it.
--
-- Grafana reads them through views only, as `grafana_rogo_ro` (rule.grafana-reads-run-audit-only):
-- each new view is granted SELECT by name below, and nothing else is.

-- CreateTable
CREATE TABLE "run_audit"."obligation_ledger" (
    "audit_id" UUID NOT NULL,
    "attempt_id" TEXT NOT NULL,
    "activity_type" TEXT NOT NULL,
    "role" VARCHAR(16) NOT NULL,
    "producer" TEXT NOT NULL,
    "producer_attempt_id" TEXT,
    "obligation_id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "n" INTEGER,
    "level" VARCHAR(16),
    "granularity" VARCHAR(16) NOT NULL,
    "ledger_digest" TEXT,
    "digest_match" BOOLEAN,
    "answer" TEXT,
    "verified" TEXT,
    "locator" TEXT,
    "reason" TEXT,
    "assessment" TEXT,
    "findings" INTEGER,
    "blocking_findings" INTEGER,
    "standing" VARCHAR(16),
    "final" BOOLEAN,
    "disputes" INTEGER,
    "resolved" BOOLEAN,

    CONSTRAINT "obligation_ledger_pkey" PRIMARY KEY ("audit_id","attempt_id","producer","obligation_id")
);

-- CreateTable
CREATE TABLE "run_audit"."coverage" (
    "audit_id" UUID NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "key" TEXT NOT NULL,
    "activity_type" TEXT,
    "source" VARCHAR(16),
    "area" TEXT,
    "concern" VARCHAR(40),
    "weight" TEXT,
    "detail" TEXT,
    "listed" BOOLEAN,
    "reached" INTEGER,
    "generic" INTEGER,
    "uncovered" BOOLEAN,

    CONSTRAINT "coverage_pkey" PRIMARY KEY ("audit_id","kind","key")
);

-- AddForeignKey
ALTER TABLE "run_audit"."obligation_ledger" ADD CONSTRAINT "obligation_ledger_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "run_audit"."audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_audit"."coverage" ADD CONSTRAINT "coverage_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "run_audit"."audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ── The views ────────────────────────────────────────────────────────────────

-- The latest audit's obligations × attempts.
CREATE VIEW "run_audit"."v_obligation_ledger" AS
SELECT a."id" AS "audit_id",
       a."record_id",
       a."change_request_id",
       a."cr_number",
       a."customer_id",
       a."repository_id",
       a."check_set",
       a."sealed_at",
       a."rebuild",
       o."attempt_id",
       o."activity_type",
       o."role",
       o."producer",
       o."producer_attempt_id",
       o."obligation_id",
       o."document_id",
       o."n",
       o."level",
       o."granularity",
       o."ledger_digest",
       o."digest_match",
       o."answer",
       o."verified",
       o."locator",
       o."reason",
       o."assessment",
       o."findings",
       o."blocking_findings",
       o."standing",
       o."final",
       o."disputes",
       o."resolved"
FROM "run_audit"."v_latest_audits" a
JOIN "run_audit"."obligation_ledger" o ON o."audit_id" = a."id";

-- Across runs, per repository, producer and obligation, read from the final record of each
-- producer's chain: how often it was given, answered not applicable, not followed, disputed (over
-- the chain), resolved, and left disputed at seal. Dead obligations (always not applicable, never
-- disputed) and level drift (an `explain` never or often disputed) are read from here.
CREATE VIEW "run_audit"."v_obligation_stats" AS
SELECT o."repository_id",
       o."producer",
       o."obligation_id",
       o."document_id",
       max(o."level") AS "level",
       max(o."granularity") AS "granularity",
       count(DISTINCT o."audit_id")::int AS "runs",
       count(*) FILTER (WHERE o."answer" = 'not_applicable')::int AS "not_applicable",
       count(*) FILTER (WHERE o."answer" = 'not_followed')::int AS "not_followed",
       count(*) FILTER (WHERE o."answer" IS NULL)::int AS "unanswered",
       coalesce(sum(o."disputes"), 0)::int AS "disputes",
       count(*) FILTER (WHERE o."resolved")::int AS "resolved",
       count(*) FILTER (WHERE o."standing" = 'disputed')::int AS "disputed_at_seal",
       max(o."sealed_at") AS "last_sealed_at"
FROM "run_audit"."v_obligation_ledger" o
WHERE o."role" = 'doer' AND o."final"
GROUP BY o."repository_id", o."producer", o."obligation_id", o."document_id";

-- The latest audit's coverage facts.
CREATE VIEW "run_audit"."v_coverage" AS
SELECT a."id" AS "audit_id",
       a."record_id",
       a."change_request_id",
       a."cr_number",
       a."customer_id",
       a."repository_id",
       a."check_set",
       a."sealed_at",
       a."rebuild",
       c."kind",
       c."key",
       c."activity_type",
       c."source",
       c."area",
       c."concern",
       c."weight",
       c."detail",
       c."listed",
       c."reached",
       c."generic",
       c."uncovered"
FROM "run_audit"."v_latest_audits" a
JOIN "run_audit"."coverage" c ON c."audit_id" = a."id";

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
  "run_audit"."v_obligation_ledger",
  "run_audit"."v_obligation_stats",
  "run_audit"."v_coverage"
TO "grafana_rogo_ro";
