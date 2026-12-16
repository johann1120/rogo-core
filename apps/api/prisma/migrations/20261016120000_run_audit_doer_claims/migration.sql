-- The run audit's doer claims and ready-check catches (in-session-doer-validation 10.4, 10.5; check
-- set `audit@6`, which 10.3's attestation quality opened).
--
-- `run_audit.doer_claims` holds `doer.claims@1`'s rows — per producer record and obligation it
-- answered, what backed the claim: code (`verified: checked`), the judge's call on the delivered
-- answer, a review that attested it with its own evidence, or nothing (claim-only), its strongest
-- class, and what became of the judge's calls the doer was told of (fixed, answered, not
-- re-judged, unresolved); and per producer record the judge's rounds, calls and results by kind.
-- `run_audit.ready_check_items` holds `review.ready_check@2`'s rows — each item a run's gate (the
-- obligation ids on its refusals; null, unknown, on a refusal stored without them), its
-- ready-for-review turn or its judge caught, or its ready turn answered, by which caught it first,
-- and whether a later reviewer disputed it anyway. Derived, rebuilt with the audit
-- (`pnpm run-audit:rebuild`), cascaded with it.
--
-- Grafana reads them through views only, as `grafana_rogo_ro` (rule.grafana-reads-run-audit-only):
-- each new view is granted SELECT by name below, and nothing else is.


-- CreateTable
CREATE TABLE "run_audit"."doer_claims" (
    "audit_id" UUID NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "key" TEXT NOT NULL,
    "attempt_id" TEXT NOT NULL,
    "activity_type" TEXT NOT NULL,
    "phase_id" TEXT,
    "final" BOOLEAN NOT NULL DEFAULT false,
    "obligation_id" TEXT,
    "document_id" TEXT,
    "n" INTEGER,
    "level" VARCHAR(16),
    "answer" TEXT,
    "verified" TEXT,
    "code_checked" BOOLEAN,
    "judged" BOOLEAN,
    "judge_result" TEXT,
    "judge_call" TEXT,
    "judge_reason" TEXT,
    "judge_reply" BOOLEAN,
    "attested" BOOLEAN,
    "attested_by" TEXT,
    "claim_class" VARCHAR(20),
    "judge_fix" VARCHAR(16),
    "rounds" INTEGER,
    "calls" INTEGER,
    "supports" INTEGER,
    "contradicts" INTEGER,
    "unsupported" INTEGER,
    "not_checked" INTEGER,
    "dropped" INTEGER,
    "called_out" INTEGER,
    "fixed" INTEGER,
    "answered" INTEGER,
    "not_rejudged" INTEGER,
    "unresolved" INTEGER,

    CONSTRAINT "doer_claims_pkey" PRIMARY KEY ("audit_id","kind","key")
);

-- CreateTable
CREATE TABLE "run_audit"."ready_check_items" (
    "audit_id" UUID NOT NULL,
    "attempt_id" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "activity_type" TEXT NOT NULL,
    "role" VARCHAR(10) NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "outcome" TEXT,
    "caught_by_gate" BOOLEAN,
    "caught_by_ready_check" BOOLEAN NOT NULL DEFAULT false,
    "caught_by_judge" BOOLEAN,
    "judge_dropped" BOOLEAN,
    "caught_by" VARCHAR(12) NOT NULL,
    "disputed_later" BOOLEAN,
    "disputed_by" TEXT,

    CONSTRAINT "ready_check_items_pkey" PRIMARY KEY ("audit_id","attempt_id","ref")
);

-- AddForeignKey
ALTER TABLE "run_audit"."doer_claims" ADD CONSTRAINT "doer_claims_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "run_audit"."audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_audit"."ready_check_items" ADD CONSTRAINT "ready_check_items_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "run_audit"."audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- ── The views ────────────────────────────────────────────────────────────────

-- The latest audit's claim rows and judge rows.
CREATE VIEW "run_audit"."v_doer_claims" AS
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
       c."attempt_id",
       c."activity_type",
       c."phase_id",
       c."final",
       c."obligation_id",
       c."document_id",
       c."n",
       c."level",
       c."answer",
       c."verified",
       c."code_checked",
       c."judged",
       c."judge_result",
       c."judge_call",
       c."judge_reason",
       c."judge_reply",
       c."attested",
       c."attested_by",
       c."claim_class",
       c."judge_fix",
       c."rounds",
       c."calls",
       c."supports",
       c."contradicts",
       c."unsupported",
       c."not_checked",
       c."dropped",
       c."called_out",
       c."fixed",
       c."answered",
       c."not_rejudged",
       c."unresolved"
FROM "run_audit"."v_latest_audits" a
JOIN "run_audit"."doer_claims" c ON c."audit_id" = a."id";

-- Per run, producer and document (the latest audit of each record that has `doer.claims` rows),
-- over the claims the run sealed with (the final record of each producer chain): how many, how
-- many of them code checked, the judge called, a review attested with its own evidence, and how
-- many had none of these; their strongest class; and the judge's calls the doer was told of, with
-- how many it fixed, answered, left un-rejudged or unresolved. What the Run audit and Runs
-- dashboards' claim panels read; a run's totals are the sum over its documents.
CREATE VIEW "run_audit"."v_doer_claim_stats" AS
SELECT c."audit_id",
       c."record_id",
       c."change_request_id",
       c."cr_number",
       c."customer_id",
       c."repository_id",
       c."check_set",
       c."sealed_at",
       c."rebuild",
       c."activity_type",
       c."document_id",
       count(*)::int AS "claims",
       count(*) FILTER (WHERE c."level" = 'must')::int AS "musts",
       count(*) FILTER (WHERE c."code_checked")::int AS "code_checked",
       count(*) FILTER (WHERE c."judged")::int AS "judged",
       count(*) FILTER (WHERE c."attested")::int AS "reviewer_attested",
       count(*) FILTER (WHERE c."claim_class" = 'claim_only')::int AS "claim_only",
       count(*) FILTER (WHERE c."claim_class" = 'code_checked')::int AS "class_code_checked",
       count(*) FILTER (WHERE c."claim_class" = 'judged')::int AS "class_judged",
       count(*) FILTER (WHERE c."claim_class" = 'reviewer_attested')::int AS "class_reviewer_attested",
       count(*) FILTER (WHERE c."judge_fix" IS NOT NULL)::int AS "judge_called_out",
       count(*) FILTER (WHERE c."judge_fix" = 'fixed')::int AS "judge_fixed",
       count(*) FILTER (WHERE c."judge_fix" = 'answered')::int AS "judge_answered",
       count(*) FILTER (WHERE c."judge_fix" = 'not_rejudged')::int AS "judge_not_rejudged",
       count(*) FILTER (WHERE c."judge_fix" = 'unresolved')::int AS "judge_unresolved",
       (count(*) FILTER (WHERE c."claim_class" = 'claim_only')::float8 / nullif(count(*), 0)) AS "claim_only_rate"
FROM "run_audit"."v_doer_claims" c
WHERE c."kind" = 'claim' AND c."final"
GROUP BY c."audit_id", c."record_id", c."change_request_id", c."cr_number", c."customer_id",
         c."repository_id", c."check_set", c."sealed_at", c."rebuild", c."activity_type",
         c."document_id";

-- The latest audit's ready-check items.
CREATE VIEW "run_audit"."v_ready_check_items" AS
SELECT a."id" AS "audit_id",
       a."record_id",
       a."change_request_id",
       a."cr_number",
       a."customer_id",
       a."repository_id",
       a."check_set",
       a."sealed_at",
       a."rebuild",
       r."attempt_id",
       r."ref",
       r."activity_type",
       r."role",
       r."kind",
       r."outcome",
       r."caught_by_gate",
       r."caught_by_ready_check",
       r."caught_by_judge",
       r."judge_dropped",
       r."caught_by",
       r."disputed_later",
       r."disputed_by"
FROM "run_audit"."v_latest_audits" a
JOIN "run_audit"."ready_check_items" r ON r."audit_id" = a."id";

-- Per run and activity type: the items its runs' checks caught or its ready turn answered, how
-- many each check caught (an item can be caught by more than one), which caught it first, the
-- items whose gate catches are unknown, and against later disputes — caught and held, caught and
-- disputed anyway, caught by none and disputed (what only a reviewer found).
CREATE VIEW "run_audit"."v_ready_check_stats" AS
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
       r."role",
       count(*)::int AS "items",
       count(*) FILTER (WHERE r."caught_by_gate")::int AS "gate",
       count(*) FILTER (WHERE r."caught_by_ready_check")::int AS "ready_check",
       count(*) FILTER (WHERE r."caught_by_judge")::int AS "judge",
       count(*) FILTER (WHERE r."judge_dropped")::int AS "judge_dropped",
       count(*) FILTER (WHERE r."caught_by" = 'gate')::int AS "first_gate",
       count(*) FILTER (WHERE r."caught_by" = 'ready_check')::int AS "first_ready_check",
       count(*) FILTER (WHERE r."caught_by" = 'judge')::int AS "first_judge",
       count(*) FILTER (WHERE r."caught_by" = 'none')::int AS "caught_by_none",
       count(*) FILTER (WHERE r."caught_by" = 'unknown')::int AS "first_unknown",
       count(*) FILTER (WHERE r."kind" = 'obligation' AND r."caught_by_gate" IS NULL)::int AS "gate_unknown",
       count(*) FILTER (WHERE (r."caught_by_gate" OR r."caught_by_ready_check" OR r."caught_by_judge")
                          AND r."disputed_later" IS FALSE)::int AS "caught_held",
       count(*) FILTER (WHERE (r."caught_by_gate" OR r."caught_by_ready_check" OR r."caught_by_judge")
                          AND r."disputed_later")::int AS "caught_disputed_later",
       count(*) FILTER (WHERE r."caught_by" = 'none' AND r."disputed_later")::int AS "missed_disputed_later"
FROM "run_audit"."v_ready_check_items" r
GROUP BY r."audit_id", r."record_id", r."change_request_id", r."cr_number", r."customer_id",
         r."repository_id", r."check_set", r."sealed_at", r."rebuild", r."activity_type", r."role";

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
  "run_audit"."v_doer_claims",
  "run_audit"."v_doer_claim_stats",
  "run_audit"."v_ready_check_items",
  "run_audit"."v_ready_check_stats"
TO "grafana_rogo_ro";
