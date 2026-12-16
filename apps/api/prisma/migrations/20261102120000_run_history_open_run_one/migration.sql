-- Run history, run 1 for every change request started before it (_plans/activity-data-model.md,
-- 3.4, the migration half). From Phase 3 a start opens its run (`RecordPlacement.openRun`,
-- start-change-request.ts) and a start-over opens the next (recovery.ts); a change request started
-- before that has none. This opens run 1 for each, `source = 'inferred'` (no workflow told it),
-- and points `current_run_id` at it, so the executor's placement (3.2), a later-step recovery and
-- every reader find "the current run" on every started change request.
--
-- Which change requests get run 1: every one that has no run yet and was ever started — a start
-- claimed it (`started_by`), it ran (`started_at`), or it holds a record other than its intake's.
-- A draft that has never started gets none: its intake record is the one record outside runs and
-- rounds (3.6, the intake CHECK in 7.1), and its first start opens run 1 itself (`reason =
-- 'start'`). The same holds for a draft a stranded reset put back (its claim and its records but
-- the intake's erased), and for a draft cancelled or archived before any start.
--
-- Ended change requests (completed, cancelled, failed) get run 1 too, and it stays open
-- (`ended_at` NULL): a run ends only when the next one opens or a stranded reset ends it, never
-- when its change request ends, and `current_run_id` is "the latest run".
--
-- `started_at` is the change request's start, else its creation; `started_by` who claimed the
-- start (NULL on a change request from before the claim). `reason = 'start'`: the one start run
-- per change request (`cr_runs_one_start_per_cr`).
--
-- Idempotent: a change request with any run is skipped, and `current_run_id` is set only where it
-- is NULL. The inference of in-flight records' placement (which round each record is in) is not
-- this migration's: the executor places a call without a path by `infer-placement.ts` (3.4's
-- other half), and the backfill script places the past (Phase 4).

INSERT INTO "change_requests"."cr_runs"
  ("id", "change_request_id", "number", "reason", "redo_request_id", "started_at", "started_by",
   "ended_at", "end_reason", "source")
SELECT gen_random_uuid(), cr."id", 1, 'start', NULL, COALESCE(cr."started_at", cr."created_at"),
       cr."started_by", NULL, NULL, 'inferred'
FROM "change_requests"."change_requests" cr
WHERE NOT EXISTS (
        SELECT 1 FROM "change_requests"."cr_runs" run WHERE run."change_request_id" = cr."id")
  AND (
        cr."started_by" IS NOT NULL
     OR cr."started_at" IS NOT NULL
     OR EXISTS (
          SELECT 1 FROM "change_requests"."activity_records" ar
          WHERE ar."change_request_id" = cr."id" AND ar."activity_type" <> 'request_intake')
  );

UPDATE "change_requests"."change_requests" cr
SET "current_run_id" = run."id"
FROM "change_requests"."cr_runs" run
WHERE run."change_request_id" = cr."id"
  AND run."number" = 1
  AND run."source" = 'inferred'
  AND cr."current_run_id" IS NULL;
