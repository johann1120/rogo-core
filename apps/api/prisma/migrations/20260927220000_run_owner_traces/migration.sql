-- A model run's trace belongs to its owner, not always to a change request
-- (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4b).
--
-- `agent_sessions`, `agent_turns` and `model_requests` hung off an activity
-- record, and the last two carried its change request, all NOT NULL: a model
-- run outside a CR (change request intake's, first) could not be recorded or
-- priced. Each table now names one owner: an activity record, as every row
-- does today, or a feature's record (`owner_feature`, `owner_id`, and the
-- customer it belongs to). Nothing is backfilled: every existing row has an
-- activity record, so every CHECK below holds on it.
--
-- Generated with `prisma migrate diff --from-config-datasource --to-schema
-- prisma/schema.prisma --script`. The CHECKs at the end are written by hand:
-- Prisma does not model them and ignores them when it diffs, so the next
-- `prisma migrate dev` sees no drift.

-- AlterTable
ALTER TABLE "agent_sessions" ADD COLUMN     "customer_id" UUID,
ADD COLUMN     "owner_feature" VARCHAR(40),
ADD COLUMN     "owner_id" UUID,
ALTER COLUMN "activity_record_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "agent_turns" ADD COLUMN     "customer_id" UUID,
ADD COLUMN     "owner_feature" VARCHAR(40),
ADD COLUMN     "owner_id" UUID,
ALTER COLUMN "activity_record_id" DROP NOT NULL,
ALTER COLUMN "change_request_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "model_requests" ADD COLUMN     "customer_id" UUID,
ADD COLUMN     "owner_feature" VARCHAR(40),
ADD COLUMN     "owner_id" UUID,
ALTER COLUMN "activity_record_id" DROP NOT NULL,
ALTER COLUMN "change_request_id" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "agent_sessions_owner_feature_owner_id_idx" ON "agent_sessions"("owner_feature", "owner_id");

-- CreateIndex
CREATE INDEX "agent_turns_owner_feature_owner_id_idx" ON "agent_turns"("owner_feature", "owner_id");

-- CreateIndex
CREATE INDEX "model_requests_owner_feature_owner_id_idx" ON "model_requests"("owner_feature", "owner_id");

-- Exactly one owner: an activity record, or a feature's record.
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_one_owner"
  CHECK ((activity_record_id IS NULL) <> (owner_id IS NULL));
ALTER TABLE "agent_turns" ADD CONSTRAINT "agent_turns_one_owner"
  CHECK ((activity_record_id IS NULL) <> (owner_id IS NULL));
ALTER TABLE "model_requests" ADD CONSTRAINT "model_requests_one_owner"
  CHECK ((activity_record_id IS NULL) <> (owner_id IS NULL));

-- A feature owner is whole or absent: its label, its record and its customer
-- together, so a feature's run is always readable by owner and by customer.
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_feature_owner_whole"
  CHECK ((owner_feature IS NULL) = (owner_id IS NULL) AND (customer_id IS NULL) = (owner_id IS NULL));
ALTER TABLE "agent_turns" ADD CONSTRAINT "agent_turns_feature_owner_whole"
  CHECK ((owner_feature IS NULL) = (owner_id IS NULL) AND (customer_id IS NULL) = (owner_id IS NULL));
ALTER TABLE "model_requests" ADD CONSTRAINT "model_requests_feature_owner_whole"
  CHECK ((owner_feature IS NULL) = (owner_id IS NULL) AND (customer_id IS NULL) = (owner_id IS NULL));

-- A change request exactly when an activity record: every cost view reads a
-- CR's rows by `change_request_id`, so an activity's row without it would
-- drop out of the CR's cost, and a feature's row with one would count in it.
ALTER TABLE "agent_turns" ADD CONSTRAINT "agent_turns_change_request_with_activity"
  CHECK ((change_request_id IS NULL) = (activity_record_id IS NULL));
ALTER TABLE "model_requests" ADD CONSTRAINT "model_requests_change_request_with_activity"
  CHECK ((change_request_id IS NULL) = (activity_record_id IS NULL));
