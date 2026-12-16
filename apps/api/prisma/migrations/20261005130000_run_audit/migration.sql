-- The run audit (_plans/cr-retro/run-audit-service.md, 3.1 and 4.1).
--
-- Schema `run_audit`: the standard rule checks' results on every final run record — derived
-- data, rebuilt from the record whenever the checks change. One audit per record and check set
-- version, claimed first so two triggers make one analysis and one audit; its check results, and
-- the rows of `run.numbers`, `run.document_ledger` and `run.attempts`. The findings stay in
-- `run_analysis.findings`, under the audit's analysis. Plain ids, no foreign keys into other
-- schemas: a record outlives its CR, and so does its audit.
--
-- The views are the only things Grafana reads, as `grafana_rogo_ro`
-- (rule.grafana-reads-run-audit-only). The role is cluster-wide and NOLOGIN here: the api's
-- entrypoint gives it LOGIN and its password from GRAFANA_ROGO_RO_PASSWORD
-- (apps/api/scripts/grafana-role.ts), so the password is never in SQL or in git. Its grants are
-- per database and per view, by name: no default privileges, which would cover future tables too.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "run_audit";

-- CreateTable
CREATE TABLE "run_audit"."claims" (
    "record_id" UUID NOT NULL,
    "set_version" INTEGER NOT NULL,
    "check_set" VARCHAR(40) NOT NULL,
    "state" VARCHAR(10) NOT NULL,
    "analysis_id" UUID,
    "claimed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimed_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claims_pkey" PRIMARY KEY ("record_id","set_version")
);

-- CreateTable
CREATE TABLE "run_audit"."audits" (
    "id" UUID NOT NULL,
    "record_id" UUID NOT NULL,
    "check_set" VARCHAR(40) NOT NULL,
    "set_version" INTEGER NOT NULL,
    "analysis_id" UUID NOT NULL,
    "rebuild" BOOLEAN NOT NULL DEFAULT false,
    "change_request_id" UUID NOT NULL,
    "cr_number" INTEGER NOT NULL,
    "customer_id" UUID,
    "repository_id" UUID,
    "cr_status" VARCHAR(100),
    "sealed_at" TIMESTAMPTZ,
    "audited_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "complete" BOOLEAN NOT NULL,
    "blocking_failed" INTEGER NOT NULL,
    "advisory_failed" INTEGER NOT NULL,
    "errored" INTEGER NOT NULL,
    "passed" INTEGER NOT NULL,

    CONSTRAINT "audits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "run_audit"."check_results" (
    "audit_id" UUID NOT NULL,
    "check_id" VARCHAR(80) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "severity" VARCHAR(10) NOT NULL,
    "error" TEXT,
    "metrics" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "check_results_pkey" PRIMARY KEY ("audit_id","check_id")
);

-- CreateTable
CREATE TABLE "run_audit"."numbers" (
    "audit_id" UUID NOT NULL,
    "scope" VARCHAR(20) NOT NULL,
    "key" TEXT NOT NULL,
    "metric" VARCHAR(60) NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "numbers_pkey" PRIMARY KEY ("audit_id","scope","key","metric")
);

-- CreateTable
CREATE TABLE "run_audit"."document_ledger" (
    "audit_id" UUID NOT NULL,
    "attempt_id" TEXT NOT NULL,
    "activity_type" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "severity" TEXT,
    "claimed_status" TEXT,
    "verified" TEXT,
    "attestation" TEXT,
    "attested_by_attempt_id" TEXT,
    "not_delivered_to" TEXT,

    CONSTRAINT "document_ledger_pkey" PRIMARY KEY ("audit_id","attempt_id","document_id")
);

-- CreateTable
CREATE TABLE "run_audit"."attempts" (
    "audit_id" UUID NOT NULL,
    "attempt_id" TEXT NOT NULL,
    "activity_record_id" TEXT NOT NULL,
    "activity_type" TEXT NOT NULL,
    "step_key" TEXT,
    "status" TEXT NOT NULL,
    "trigger" TEXT,
    "error" TEXT,
    "harness" TEXT,
    "model" TEXT,
    "subscription" TEXT,
    "started_at" TIMESTAMPTZ,
    "duration_ms" BIGINT,
    "ticket_wait_ms" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "attempts_pkey" PRIMARY KEY ("audit_id","attempt_id")
);

-- CreateTable
CREATE TABLE "run_audit"."settings" (
    "key" VARCHAR(100) NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "claims_state_claimed_at_idx" ON "run_audit"."claims"("state", "claimed_at");

-- CreateIndex
CREATE INDEX "audits_change_request_id_idx" ON "run_audit"."audits"("change_request_id");

-- CreateIndex
CREATE INDEX "audits_sealed_at_idx" ON "run_audit"."audits"("sealed_at");

-- CreateIndex
CREATE UNIQUE INDEX "audits_record_id_set_version_key" ON "run_audit"."audits"("record_id", "set_version");

-- AddForeignKey
ALTER TABLE "run_audit"."check_results" ADD CONSTRAINT "check_results_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "run_audit"."audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_audit"."numbers" ADD CONSTRAINT "numbers_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "run_audit"."audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_audit"."document_ledger" ADD CONSTRAINT "document_ledger_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "run_audit"."audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_audit"."attempts" ADD CONSTRAINT "attempts_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "run_audit"."audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ── The views ────────────────────────────────────────────────────────────────

-- Per record, the audit with the highest set version: a rebuild under an older set adds its rows
-- without replacing a newer one.
CREATE VIEW "run_audit"."v_latest_audits" AS
SELECT DISTINCT ON (a."record_id") a.*
FROM "run_audit"."audits" a
ORDER BY a."record_id", a."set_version" DESC;

-- The latest audit's checks and their status.
CREATE VIEW "run_audit"."v_check_results" AS
SELECT a."id" AS "audit_id",
       a."record_id",
       a."change_request_id",
       a."cr_number",
       a."customer_id",
       a."repository_id",
       a."check_set",
       a."sealed_at",
       a."rebuild",
       c."check_id",
       c."status",
       c."severity",
       c."error",
       c."metrics"
FROM "run_audit"."v_latest_audits" a
JOIN "run_audit"."check_results" c ON c."audit_id" = a."id";

-- The latest audit's findings, read from `run_analysis.findings` by the audit's analysis, with
-- the CR, the check, and whether its check is blocking or advisory (`check_severity`).
CREATE VIEW "run_audit"."v_findings" AS
SELECT f."id" AS "finding_id",
       a."id" AS "audit_id",
       a."record_id",
       a."change_request_id",
       a."cr_number",
       a."customer_id",
       a."repository_id",
       a."check_set",
       a."sealed_at",
       a."rebuild",
       f."check_or_kind" AS "check_id",
       COALESCE(c."severity", CASE f."severity" WHEN 'major' THEN 'blocking' ELSE 'advisory' END) AS "check_severity",
       f."severity",
       f."category",
       f."target",
       f."step",
       f."key",
       f."title",
       f."suggestion",
       f."evidence",
       f."fingerprint",
       f."created_at"
FROM "run_audit"."v_latest_audits" a
JOIN "run_analysis"."findings" f ON f."analysis_id" = a."analysis_id"
LEFT JOIN "run_audit"."check_results" c
  ON c."audit_id" = a."id" AND c."check_id" = f."check_or_kind";

-- The latest audit's numbers: one tall table, easy to chart.
CREATE VIEW "run_audit"."v_numbers" AS
SELECT a."id" AS "audit_id",
       a."record_id",
       a."change_request_id",
       a."cr_number",
       a."customer_id",
       a."repository_id",
       a."sealed_at",
       a."rebuild",
       n."scope",
       n."key",
       n."metric",
       n."value"
FROM "run_audit"."v_latest_audits" a
JOIN "run_audit"."numbers" n ON n."audit_id" = a."id";

-- The latest audit's documents × attempts.
CREATE VIEW "run_audit"."v_document_ledger" AS
SELECT a."id" AS "audit_id",
       a."record_id",
       a."change_request_id",
       a."cr_number",
       a."customer_id",
       a."repository_id",
       a."sealed_at",
       l."attempt_id",
       l."activity_type",
       l."document_id",
       l."severity",
       l."claimed_status",
       l."verified",
       l."attestation",
       l."attested_by_attempt_id",
       l."not_delivered_to"
FROM "run_audit"."v_latest_audits" a
JOIN "run_audit"."document_ledger" l ON l."audit_id" = a."id";

-- The latest audit's attempts, each with its ticket waits.
CREATE VIEW "run_audit"."v_attempts" AS
SELECT a."id" AS "audit_id",
       a."record_id",
       a."change_request_id",
       a."cr_number",
       a."customer_id",
       a."repository_id",
       a."sealed_at",
       t."attempt_id",
       t."activity_record_id",
       t."activity_type",
       t."step_key",
       t."status",
       t."trigger",
       t."error",
       t."harness",
       t."model",
       t."subscription",
       t."started_at",
       t."duration_ms",
       t."ticket_wait_ms"
FROM "run_audit"."v_latest_audits" a
JOIN "run_audit"."attempts" t ON t."audit_id" = a."id";

-- What is overdue: a claim still pending 15 minutes after it was first taken, and a final record
-- sealed more than 15 minutes ago with no audit under any set and no claim on it. The second
-- reads `run_records.records` by plain id (read-only); the service itself reads records only
-- through the Run Analysis Service.
CREATE VIEW "run_audit"."v_audit_overdue" AS
SELECT 'pending' AS "reason",
       c."record_id",
       r."change_request_id",
       r."cr_number",
       c."check_set",
       c."created_at" AS "since",
       c."claimed_by"
FROM "run_audit"."claims" c
LEFT JOIN "run_records"."records" r ON r."id" = c."record_id"
WHERE c."state" = 'pending' AND c."created_at" < now() - interval '15 minutes'
UNION ALL
SELECT 'not_audited' AS "reason",
       r."id" AS "record_id",
       r."change_request_id",
       r."cr_number",
       NULL AS "check_set",
       r."created_at" AS "since",
       NULL AS "claimed_by"
FROM "run_records"."records" r
WHERE r."kind" = 'final'
  AND r."created_at" < now() - interval '15 minutes'
  AND NOT EXISTS (SELECT 1 FROM "run_audit"."audits" a WHERE a."record_id" = r."id")
  AND NOT EXISTS (SELECT 1 FROM "run_audit"."claims" c WHERE c."record_id" = r."id" AND c."state" = 'pending');

-- Records whose latest audit failed `record.gaps`: the record lists a gap it did not expect.
CREATE VIEW "run_audit"."v_capture_gaps" AS
SELECT "audit_id",
       "record_id",
       "change_request_id",
       "cr_number",
       "customer_id",
       "repository_id",
       "sealed_at",
       "rebuild",
       "check_id",
       "metrics"
FROM "run_audit"."v_check_results"
WHERE "check_id" LIKE 'record.gaps@%' AND "status" = 'fail';

-- ── Grafana's read-only role ─────────────────────────────────────────────────

-- Idempotent: the role is cluster-wide, and local's `rogo`, develop's `rogo_develop` and Prisma's
-- shadow database all run this migration on one cluster, perhaps at once.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'grafana_rogo_ro') THEN
    CREATE ROLE "grafana_rogo_ro" NOLOGIN;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;

GRANT USAGE ON SCHEMA "run_audit" TO "grafana_rogo_ro";
GRANT SELECT ON
  "run_audit"."v_latest_audits",
  "run_audit"."v_check_results",
  "run_audit"."v_findings",
  "run_audit"."v_numbers",
  "run_audit"."v_document_ledger",
  "run_audit"."v_attempts",
  "run_audit"."v_audit_overdue",
  "run_audit"."v_capture_gaps"
TO "grafana_rogo_ro";
