-- A run asking the person (_plans/mvp-rework/05-asking-the-person.md, "Data model"): one row per
-- accepted `ask_person` call, in the change-requests domain's schema (13's map names it
-- `change_requests`; 13 lists `person_asks` as already in place there and does not move it). The
-- schema and the table are created IF NOT EXISTS so 04, 05 and 13 land in any order; the change
-- request table stays in `public` until 13, so the foreign key names it there.
--
-- `state`: drafted → asked | withdrawn. After `asked` the ticket is the lifecycle (pending →
-- resolved `answered` | cancelled): no second status to drift. `claimed_at`: an answer is being
-- accepted (the `ask` chat hold is closed); cleared when it is refused.
--
-- `interactive_tickets.kind` / `outcome` are varchar: kind `ask` and outcome `answered` need no
-- column change. `activity_records.status` gains `asked` the same way.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "change_requests";

-- CreateTable
CREATE TABLE IF NOT EXISTS "change_requests"."person_asks" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "phase_id" UUID,
    "activity_type" VARCHAR(100) NOT NULL,
    "step_key" VARCHAR(255) NOT NULL,
    "activity_record_id" UUID NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "ticket_id" UUID,
    "session_id" VARCHAR(255),
    "session_key" VARCHAR(255),
    "items" JSONB NOT NULL,
    "judge" JSONB NOT NULL,
    "answers" JSONB,
    "claimed_at" TIMESTAMPTZ,
    "answered_by" VARCHAR(255),
    "answered_at" TIMESTAMPTZ,
    "delivered_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "person_asks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "person_asks_state_check" CHECK ("state" IN ('drafted', 'asked', 'withdrawn'))
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "person_asks_ticket_id_key" ON "change_requests"."person_asks"("ticket_id");
CREATE INDEX IF NOT EXISTS "person_asks_change_request_id_step_key_idx" ON "change_requests"."person_asks"("change_request_id", "step_key");

-- AddForeignKey
ALTER TABLE "change_requests"."person_asks" DROP CONSTRAINT IF EXISTS "person_asks_change_request_id_fkey";
ALTER TABLE "change_requests"."person_asks" ADD CONSTRAINT "person_asks_change_request_id_fkey"
  FOREIGN KEY ("change_request_id") REFERENCES "public"."change_requests"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written: a headless session that ended on an ask is kept for its answer (01's anchor end
-- reasons gain `asked`; widens 20261018210000's check).
ALTER TABLE "hosted_sessions" DROP CONSTRAINT "hosted_sessions_end_reason_known";
ALTER TABLE "hosted_sessions" ADD CONSTRAINT "hosted_sessions_end_reason_known"
  CHECK (end_reason IS NULL OR end_reason IN
    ('idle', 'interrupted', 'interrupted_submitted', 'failed', 'delivered', 'cancelled', 'stepped_in', 'asked'));
