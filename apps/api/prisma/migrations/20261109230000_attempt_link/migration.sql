-- _plans/one-cr-store.md, Phase 5.1: the step → attempt link lives on the attempt. Each placed
-- record gets its step's round path (the step keys of its rounds, outermost first, joined by `/`),
-- its run's number, its innermost round's number and its seat, backfilled from `cr_runs`,
-- `run_steps` and `step_rounds`. The CR store writes them from here on, with the placement.

ALTER TABLE "change_requests"."activity_records"
  ADD COLUMN "step_key" VARCHAR(650),
  ADD COLUMN "run" INTEGER,
  ADD COLUMN "round" INTEGER,
  ADD COLUMN "seat" VARCHAR(340);

CREATE INDEX "activity_records_change_request_id_run_step_key_idx"
  ON "change_requests"."activity_records"("change_request_id", "run", "step_key");

WITH RECURSIVE "levels" AS (
  SELECT sr."id" AS "round_id", rs."step_key"::text AS "path", rs."parent_round_id" AS "parent"
    FROM "change_requests"."step_rounds" sr
    JOIN "change_requests"."run_steps" rs ON rs."id" = sr."run_step_id"
  UNION ALL
  SELECT l."round_id", prs."step_key" || '/' || l."path", prs."parent_round_id"
    FROM "levels" l
    JOIN "change_requests"."step_rounds" psr ON psr."id" = l."parent"
    JOIN "change_requests"."run_steps" prs ON prs."id" = psr."run_step_id"
)
UPDATE "change_requests"."activity_records" a
   SET "step_key" = l."path",
       "run" = r."number",
       "round" = sr."number",
       "seat" = COALESCE(a."seat_kind", 'single') || ':' || COALESCE(a."seat_key", 'main')
  FROM "levels" l
  JOIN "change_requests"."step_rounds" sr ON sr."id" = l."round_id"
  JOIN "change_requests"."cr_runs" r ON r."id" = sr."run_id"
 WHERE l."parent" IS NULL
   AND a."round_id" = l."round_id";
