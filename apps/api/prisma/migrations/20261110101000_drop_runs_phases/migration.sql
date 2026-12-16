-- _plans/one-cr-store.md, Phase 6.1 and 6.2: the run history and the implementation phases live in
-- the CR store's document (`cr.doc.runs`, `cr.doc.currentRunId`, `cr.doc.phases`, copied by
-- 20261110100000_cr_store_runs_phases); nothing reads the tables any more.
--
-- The foreign keys the fold loses, each now a rule of the store
-- (`core/domain/cr-store/runs-phases.ts`, `attempt.ts`) and a case of its contract
-- (`test/port-contracts/CrStore.contract.ts`):
--   activity_records_run_id_change_request_id_fkey   attempts.start (`assertAttemptStart`)
--   activity_records_round_id_run_id_fkey            attempts.start (`assertAttemptStart`)
--   activity_records_phase_id_fkey                   attempts.start (`assertAttemptStart`)
--   change_requests_current_run_id_id_fkey           runOpened / runEnded
--   implementation_phases_run_id_change_request_id_fkey   phaseCreated
--   step_rounds_phase_id_fkey                        runPlaced
--   run_steps_*, step_rounds_run_step_id_run_id_fkey, phase_changes_phase_id_fkey: nesting in the
--   document (a step in its run, a round in its step, a phase's changes in the phase)
-- `activity_records.run_id`, `round_id` and `phase_id` stay, plain ids of the document's runs,
-- rounds and phases.

ALTER TABLE "change_requests"."activity_records" DROP CONSTRAINT IF EXISTS "activity_records_run_id_change_request_id_fkey";
ALTER TABLE "change_requests"."activity_records" DROP CONSTRAINT IF EXISTS "activity_records_round_id_run_id_fkey";
ALTER TABLE "change_requests"."activity_records" DROP CONSTRAINT IF EXISTS "activity_records_phase_id_fkey";
ALTER TABLE "change_requests"."change_requests" DROP CONSTRAINT IF EXISTS "change_requests_current_run_id_id_fkey";

ALTER TABLE "change_requests"."change_requests" DROP COLUMN "current_run_id";

DROP TABLE "change_requests"."phase_changes";
DROP TABLE "change_requests"."step_rounds" CASCADE;
DROP TABLE "change_requests"."run_steps" CASCADE;
DROP TABLE "change_requests"."implementation_phases" CASCADE;
DROP TABLE "change_requests"."cr_runs" CASCADE;
