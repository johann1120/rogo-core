-- Session resume (_plans/mvp-rework/01-session-resume.md, step 4).
--
--   1. agent_execution.session_leases — the right to drive a session key, fenced by an epoch
--      (Decision 1). Every time is the database's now(); a row is never deleted.
--   2. hosted_sessions gains the resume anchor (Decision 2): the tuple the session ran on, a
--      step's seat, the last drive's record and driver, how that drive ended, its reporting
--      baseline and the lease epoch of the last write. All nullable or defaulted: old rows
--      resume as they did.
--   3. dispatch.actions — the Dispatcher's resume of an interrupted park (Decision 8): kind
--      `resume_interrupted`, outcome `pending` (recorded before it sends), the park and step it
--      acts on, at most one row per park.
--
-- The schema/column statements are `prisma migrate diff` of schema.prisma before and after; the
-- CHECKs and the partial indexes are hand-written (Prisma cannot express them).

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "agent_execution";

-- AlterTable
ALTER TABLE "hosted_sessions" ADD COLUMN     "activity_record_id" UUID,
ADD COLUMN     "agent_id" UUID,
ADD COLUMN     "baseline" JSONB,
ADD COLUMN     "change_request_id" UUID,
ADD COLUMN     "cwd" TEXT,
ADD COLUMN     "driver" VARCHAR(10),
ADD COLUMN     "end_reason" VARCHAR(30),
ADD COLUMN     "harness" VARCHAR(50),
ADD COLUMN     "lease_epoch" BIGINT,
ADD COLUMN     "look_only" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "model" VARCHAR(100),
ADD COLUMN     "seat" JSONB;

-- AlterTable
ALTER TABLE "dispatch"."actions" ADD COLUMN     "park_event_id" VARCHAR(200),
ADD COLUMN     "step_key" VARCHAR(100);

-- CreateTable
CREATE TABLE "agent_execution"."session_leases" (
    "key" VARCHAR(100) NOT NULL,
    "epoch" BIGINT NOT NULL,
    "holder" VARCHAR(200) NOT NULL,
    "acquired_at" TIMESTAMPTZ NOT NULL,
    "renewed_at" TIMESTAMPTZ NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "released_at" TIMESTAMPTZ,

    CONSTRAINT "session_leases_pkey" PRIMARY KEY ("key")
);

-- Hand-written: what the rows may hold.
ALTER TABLE "agent_execution"."session_leases" ADD CONSTRAINT "session_leases_epoch_positive"
  CHECK (epoch > 0);
ALTER TABLE "agent_execution"."session_leases" ADD CONSTRAINT "session_leases_expires_after_acquire"
  CHECK (expires_at > acquired_at);

ALTER TABLE "hosted_sessions" ADD CONSTRAINT "hosted_sessions_driver_known"
  CHECK (driver IS NULL OR driver IN ('api', 'worker'));
ALTER TABLE "hosted_sessions" ADD CONSTRAINT "hosted_sessions_end_reason_known"
  CHECK (end_reason IS NULL OR end_reason IN
    ('idle', 'interrupted', 'interrupted_submitted', 'failed', 'delivered', 'cancelled', 'stepped_in'));

-- Hand-written: the Dispatcher's resume of an interrupted park (widens 20261010120000's kinds and
-- 20260929010000's outcomes).
ALTER TABLE "dispatch"."actions" DROP CONSTRAINT "actions_kind_known";
ALTER TABLE "dispatch"."actions" ADD CONSTRAINT "actions_kind_known"
  CHECK (kind IN ('start', 'switched_on', 'switched_off', 'pause', 'resume', 'resume_interrupted'));
ALTER TABLE "dispatch"."actions" DROP CONSTRAINT "actions_outcome_known";
ALTER TABLE "dispatch"."actions" ADD CONSTRAINT "actions_outcome_known"
  CHECK (outcome IN ('done', 'refused', 'failed', 'pending'));
-- A resume of an interrupted park names its park and step; no other action does.
ALTER TABLE "dispatch"."actions" ADD CONSTRAINT "actions_resume_interrupted_names_its_park"
  CHECK ((kind = 'resume_interrupted') = (park_event_id IS NOT NULL AND step_key IS NOT NULL));

-- One resume per park: evaluating one unchanged park twice sends once.
CREATE UNIQUE INDEX "actions_one_resume_per_park" ON "dispatch"."actions" ("park_event_id")
  WHERE kind = 'resume_interrupted';
-- The count per step of a change request (`interruptResumes`), with no time window.
CREATE INDEX "actions_resume_interrupted_by_step" ON "dispatch"."actions" ("change_request_id", "step_key")
  WHERE kind = 'resume_interrupted';
