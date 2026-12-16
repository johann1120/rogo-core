-- The stop point (_plans/mvp-rework/10-cr-orchestration.md, "Data model and migration"): the stop the
-- start admission gave a change request (`dispatcher.stopAfter`, kept on its row so the setting can
-- change while it waits), when its run reached it, and the release claim that lets it on into
-- implementation. Null everywhere for a change request started without one.
ALTER TABLE "change_requests" ADD COLUMN "stop_after" VARCHAR(50);
ALTER TABLE "change_requests" ADD COLUMN "stopped_at" TIMESTAMPTZ;
ALTER TABLE "change_requests" ADD COLUMN "released_by" VARCHAR(255);
ALTER TABLE "change_requests" ADD COLUMN "released_at" TIMESTAMPTZ;

ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_stop_after_known"
  CHECK (stop_after IS NULL OR stop_after IN ('detailed_design'));
-- A release claim is whole: who and when together.
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_release_whole"
  CHECK ((released_by IS NULL) = (released_at IS NULL));

-- The Dispatcher's two new acts: a release of a change request waiting at its stop point, and a
-- redo of its high-level or detailed design. The kinds and outcomes are the union with item 01's
-- `20261018210000_session_resume_leases` (`resume_interrupted`, `pending`), so either order of the
-- two migrations ends with every kind both need.
ALTER TABLE "dispatch"."actions" DROP CONSTRAINT "actions_kind_known";
ALTER TABLE "dispatch"."actions" ADD CONSTRAINT "actions_kind_known"
  CHECK (kind IN ('start', 'switched_on', 'switched_off', 'pause', 'resume', 'resume_interrupted', 'release', 'redo'));
ALTER TABLE "dispatch"."actions" DROP CONSTRAINT "actions_outcome_known";
ALTER TABLE "dispatch"."actions" ADD CONSTRAINT "actions_outcome_known"
  CHECK (outcome IN ('done', 'refused', 'failed', 'pending'));
