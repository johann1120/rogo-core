-- A person stepping into a running headless step (_plans/mvp-rework/04-join-any-session.md,
-- "Data model and migration"): one row per step-in, steer or copy, in the change-requests domain's
-- schema (13's map names it `change_requests`; 13 lists `step_ins` as already in place there and
-- does not move it). The schema is created IF NOT EXISTS so 04 and 13 land in either order; the
-- existing change-request tables stay in `public` until 13, so the foreign keys name them there
-- (13's `SET SCHEMA` carries them).
--
-- `outcome`: pending → stopped | too_late | withdrawn; stopped → carried_on | superseded;
-- carried_on → superseded (the gate ended without running the slot); a copy: open → closed.
-- One open steer per change request (`step_ins_one_open_steer`): a second person is refused,
-- naming the first.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "change_requests";

-- CreateTable
CREATE TABLE "change_requests"."step_ins" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "activity_record_id" UUID NOT NULL,
    "step_key" TEXT NOT NULL,
    "phase_id" UUID,
    "mode" VARCHAR(8) NOT NULL,
    "requested_by" TEXT NOT NULL,
    "conversation_id" UUID,
    "outcome" VARCHAR(16) NOT NULL,
    "anchor" JSONB,
    "requested_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stopped_at" TIMESTAMPTZ,
    "ended_at" TIMESTAMPTZ,
    "stop_wait_ms" INTEGER,
    "carry_on_message" TEXT,
    "carried_on_by" TEXT,
    "carried_on_at" TIMESTAMPTZ,
    "carry_on_record_id" UUID,
    "carry_on_resumed" BOOLEAN,

    CONSTRAINT "step_ins_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "step_ins_mode_check" CHECK ("mode" IN ('steer', 'copy')),
    CONSTRAINT "step_ins_outcome_check" CHECK ("outcome" IN
      ('pending', 'stopped', 'too_late', 'withdrawn', 'carried_on', 'superseded', 'open', 'closed'))
);

-- CreateIndex
CREATE INDEX "step_ins_change_request_id_idx" ON "change_requests"."step_ins"("change_request_id");
CREATE INDEX "step_ins_activity_record_id_idx" ON "change_requests"."step_ins"("activity_record_id");
CREATE INDEX "step_ins_requested_by_outcome_idx" ON "change_requests"."step_ins"("requested_by", "outcome");

-- One open steer per change request.
CREATE UNIQUE INDEX "step_ins_one_open_steer" ON "change_requests"."step_ins"("change_request_id")
  WHERE "mode" = 'steer' AND "outcome" IN ('pending', 'stopped');

-- AddForeignKey
ALTER TABLE "change_requests"."step_ins" ADD CONSTRAINT "step_ins_change_request_id_fkey"
  FOREIGN KEY ("change_request_id") REFERENCES "public"."change_requests"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "change_requests"."step_ins" ADD CONSTRAINT "step_ins_activity_record_id_fkey"
  FOREIGN KEY ("activity_record_id") REFERENCES "public"."activity_records"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
