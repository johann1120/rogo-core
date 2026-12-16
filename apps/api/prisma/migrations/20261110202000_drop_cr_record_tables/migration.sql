-- _plans/one-cr-store.md, Phases 6.3 and 6.4: the redos, step-ins, step comments, legacy review
-- threads, merge conflicts (with their conflicts), decision actions and functional area list
-- revisions live in the CR store's document (copied by 20261110200000_cr_store_records and
-- 20261110201000_cr_store_records_conflicts_actions_areas); nothing reads their tables any more.
--
-- The foreign keys that went with them, and what holds each now:
--   - step_comments.activity_record_id, step_ins.activity_record_id → activity_records: the
--     store-backed ports read the change request's attempts before they apply
--     (`core/cr-store-facts/step-comments.ts`, `step-ins.ts`; contract cases in
--     `test/port-contracts/CrStore.contract.ts`);
--   - base_conflicts.redo_request_id → redo_requests: the `baseConflictOpened` rule
--     (`core/domain/cr-store/apply-records.ts`);
--   - base_conflict_items.base_conflict_id → base_conflicts: the items are the merge conflict's own;
--   - cr_runs.redo_request_id, step_rounds.redo_request_id → redo_requests: the redo ids stay as
--     they were (the backfill kept them); the run history's rule on a round's opening holds them
--     once those tables fold. Guarded with IF EXISTS, as they may have gone first.
--   - each table's change_request_id → change_requests: the document is the change request's own,
--     and goes with it.
-- The unique and partial indexes (`step_ins_one_open_steer`, `base_conflicts_one_open_per_cr`,
-- (change_request_id, number), `execution_id`, (change_request_id, revision), (change_request_id,
-- purpose, action_key)) are the rules of `apply-records.ts`.

ALTER TABLE IF EXISTS "change_requests"."cr_runs" DROP CONSTRAINT IF EXISTS "cr_runs_redo_request_id_fkey";
ALTER TABLE IF EXISTS "change_requests"."step_rounds" DROP CONSTRAINT IF EXISTS "step_rounds_redo_request_id_fkey";

DROP TABLE "change_requests"."step_comments";
DROP TABLE "change_requests"."step_ins";
DROP TABLE "change_requests"."review_threads";
DROP TABLE "change_requests"."base_conflict_items";
DROP TABLE "change_requests"."base_conflicts";
DROP TABLE "change_requests"."redo_requests";
DROP TABLE "change_requests"."functional_area_list_revisions";

-- The decision log keeps its decisions and labels; the actions moved into the documents.
DROP INDEX IF EXISTS "change_requests"."model_decisions_change_request_id_purpose_action_key_key";
ALTER TABLE "change_requests"."model_decisions"
  DROP CONSTRAINT IF EXISTS "model_decisions_action_outcome_check",
  DROP COLUMN "action",
  DROP COLUMN "action_key",
  DROP COLUMN "acted_at",
  DROP COLUMN "action_outcome",
  DROP COLUMN "action_detail",
  DROP COLUMN "action_settled_at";
