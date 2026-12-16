-- The run audit's review threads (design-review-convergence 8.9; check set `audit@5`).
--
-- `run_audit.review_threads` holds `run.review_threads@1`'s rows — every review thread of the run
-- with its state at seal, the duplicates merged into it, the rounds it was spoken in, its
-- disagreements and escalation; every question a reviewer asked before its verdict and whether it
-- was answered; every review follow-up no thread stands for, with its decision. Derived, rebuilt
-- with the audit (`pnpm run-audit:rebuild`), cascaded with it.
--
-- Grafana reads them through views only, as `grafana_rogo_ro` (rule.grafana-reads-run-audit-only):
-- each new view is granted SELECT by name below, and nothing else is.

-- CreateTable
CREATE TABLE "run_audit"."review_threads" (
    "audit_id" UUID NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "step_id" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "producer" TEXT,
    "activity_type" TEXT,
    "obligation_id" TEXT,
    "state" VARCHAR(16),
    "blocking" BOOLEAN,
    "out_of_scope" BOOLEAN,
    "reviewers" INTEGER,
    "merged" INTEGER,
    "opened_round" INTEGER,
    "last_round" INTEGER,
    "rounds" INTEGER,
    "disagree_rounds" INTEGER,
    "escalated_round" INTEGER,
    "replies" INTEGER,
    "closes" INTEGER,
    "cycle" INTEGER,
    "answered" BOOLEAN,
    "follow_up" VARCHAR(10),

    CONSTRAINT "review_threads_pkey" PRIMARY KEY ("audit_id","kind","step_id","ref")
);

-- AddForeignKey
ALTER TABLE "run_audit"."review_threads" ADD CONSTRAINT "review_threads_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "run_audit"."audits"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ── The views ────────────────────────────────────────────────────────────────

-- The latest audit's threads, questions and follow-ups.
CREATE VIEW "run_audit"."v_review_threads" AS
SELECT a."id" AS "audit_id",
       a."record_id",
       a."change_request_id",
       a."cr_number",
       a."customer_id",
       a."repository_id",
       a."check_set",
       a."sealed_at",
       a."rebuild",
       t."kind",
       t."step_id",
       t."ref",
       t."producer",
       t."activity_type",
       t."obligation_id",
       t."state",
       t."blocking",
       t."out_of_scope",
       t."reviewers",
       t."merged",
       t."opened_round",
       t."last_round",
       t."rounds",
       t."disagree_rounds",
       t."escalated_round",
       t."replies",
       t."closes",
       t."cycle",
       t."answered",
       t."follow_up"
FROM "run_audit"."v_latest_audits" a
JOIN "run_audit"."review_threads" t ON t."audit_id" = a."id";

-- Per run (the latest audit of each record that has `run.review_threads` rows): threads per state,
-- the ones still owed a reply at seal, escalations, merged duplicates, the most cycles a thread
-- took, threads off the list, questions asked and answered, Q&A rounds, follow-ups per decision.
-- What the Run audit dashboard's Threads panel and the Runs dashboard's thread trends read.
CREATE VIEW "run_audit"."v_review_thread_stats" AS
SELECT t."audit_id",
       t."record_id",
       t."change_request_id",
       t."cr_number",
       t."customer_id",
       t."repository_id",
       t."check_set",
       t."sealed_at",
       t."rebuild",
       count(*) FILTER (WHERE t."kind" = 'thread')::int AS "threads",
       count(*) FILTER (WHERE t."kind" = 'thread' AND t."state" = 'open')::int AS "open",
       count(*) FILTER (WHERE t."kind" = 'thread' AND t."state" = 'replied')::int AS "replied",
       count(*) FILTER (WHERE t."kind" = 'thread' AND t."state" = 'resolved')::int AS "resolved",
       count(*) FILTER (WHERE t."kind" = 'thread' AND t."state" = 'still_open')::int AS "still_open",
       count(*) FILTER (WHERE t."kind" = 'thread' AND t."state" = 'escalated')::int AS "escalated",
       count(*) FILTER (WHERE t."kind" = 'thread' AND t."state" = 'deferred')::int AS "deferred",
       count(*) FILTER (WHERE t."kind" = 'thread' AND t."state" IN ('open', 'still_open'))::int AS "unanswered",
       count(*) FILTER (WHERE t."kind" = 'thread' AND t."obligation_id" IS NULL)::int AS "off_list",
       coalesce(sum(t."merged") FILTER (WHERE t."kind" = 'thread'), 0)::int AS "merged",
       coalesce(max(t."rounds") FILTER (WHERE t."kind" = 'thread'), 0)::int AS "max_cycles",
       coalesce(avg(t."rounds") FILTER (WHERE t."kind" = 'thread'), 0)::float8 AS "avg_cycles",
       count(*) FILTER (WHERE t."kind" = 'question')::int AS "questions",
       count(*) FILTER (WHERE t."kind" = 'question' AND t."answered")::int AS "answered_questions",
       count(DISTINCT (t."step_id", t."cycle")) FILTER (WHERE t."kind" = 'question')::int AS "qa_rounds",
       count(*) FILTER (WHERE t."follow_up" IS NOT NULL)::int AS "follow_ups",
       count(*) FILTER (WHERE t."follow_up" = 'pending')::int AS "follow_ups_pending",
       count(*) FILTER (WHERE t."follow_up" = 'accepted')::int AS "follow_ups_accepted",
       count(*) FILTER (WHERE t."follow_up" = 'declined')::int AS "follow_ups_declined"
FROM "run_audit"."v_review_threads" t
GROUP BY t."audit_id", t."record_id", t."change_request_id", t."cr_number", t."customer_id",
         t."repository_id", t."check_set", t."sealed_at", t."rebuild";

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
  "run_audit"."v_review_threads",
  "run_audit"."v_review_thread_stats"
TO "grafana_rogo_ro";
