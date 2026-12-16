-- The signal outbox, shared by both agent interfaces (_plans/work-tracking-agent-interface.md,
-- 4.3, Notes "Open: which outbox"): `agent_interface.agent_signal_outbox` holds `work.signal.*`
-- beside `cr.signal.*`.
--
-- - `subject_kind` / `subject_id`: what the signal is about — the change request, the work item or
--   the proposal — the entity a watch reads its newest signal of. Every row written before this
--   migration is a change request's: it is backfilled from `change_request_id`.
-- - `change_request_id` becomes nullable: a work signal may concern no change request.
--
-- The CHECKs at the end are written by hand: Prisma does not model them — keep them when the
-- schema is ever re-baselined. The type CHECK now admits both families by pattern; the exact names
-- are the api's (`CrSignalType` and the work signal types).

-- AlterTable
ALTER TABLE "agent_interface"."agent_signal_outbox"
  ADD COLUMN "subject_kind" VARCHAR(30),
  ADD COLUMN "subject_id" UUID,
  ALTER COLUMN "change_request_id" DROP NOT NULL;

-- Backfill: every existing row is a change request's signal.
UPDATE "agent_interface"."agent_signal_outbox"
   SET "subject_kind" = 'change_request', "subject_id" = "change_request_id"
 WHERE "subject_kind" IS NULL;

ALTER TABLE "agent_interface"."agent_signal_outbox"
  ALTER COLUMN "subject_kind" SET NOT NULL,
  ALTER COLUMN "subject_id" SET NOT NULL;

-- CreateIndex
CREATE INDEX "agent_signal_outbox_subject_kind_subject_id_seq_idx" ON "agent_interface"."agent_signal_outbox"("subject_kind", "subject_id", "seq" DESC);

-- Hand-written: both signal families.
ALTER TABLE "agent_interface"."agent_signal_outbox" DROP CONSTRAINT "agent_signal_outbox_type_check";
ALTER TABLE "agent_interface"."agent_signal_outbox" ADD CONSTRAINT "agent_signal_outbox_type_check"
  CHECK (type ~ '^(cr|work)\.signal\.[a-z_]+$');

-- Hand-written: the three subject kinds.
ALTER TABLE "agent_interface"."agent_signal_outbox" ADD CONSTRAINT "agent_signal_outbox_subject_kind_check"
  CHECK (subject_kind IN ('change_request', 'work_item', 'work_item_proposal'));

-- Hand-written: a change request's signal names it as its change request too.
ALTER TABLE "agent_interface"."agent_signal_outbox" ADD CONSTRAINT "agent_signal_outbox_change_request_subject_check"
  CHECK (subject_kind <> 'change_request' OR change_request_id = subject_id);
