-- What a decision's answer did on its own (_plans/jev/jev-pilots-implementation.md 7.2): the act
-- switches, built and left off. An automatic action is recorded on its decision's row BEFORE it is
-- taken, and settled after with what came of it: at most one action per decision, and per
-- (change request, purpose, action key) — the key names where it acted
-- (`resume:<level>:<phase id | cr>:<stepIndex>`), so a second park on the same step never acts
-- again. A row with no action holds no key (NULLs are distinct). `action_outcome` stays null for
-- an action recorded and never settled (a process stopped between the record and the signal),
-- which is never retried. Prisma does not model the outcome check at the end.

-- AlterTable
ALTER TABLE "decisions"."model_decisions" ADD COLUMN     "acted_at" TIMESTAMPTZ,
ADD COLUMN     "action" JSONB,
ADD COLUMN     "action_detail" VARCHAR(500),
ADD COLUMN     "action_key" VARCHAR(200),
ADD COLUMN     "action_outcome" VARCHAR(10),
ADD COLUMN     "action_settled_at" TIMESTAMPTZ;

-- CreateIndex
CREATE UNIQUE INDEX "model_decisions_change_request_id_purpose_action_key_key" ON "decisions"."model_decisions"("change_request_id", "purpose", "action_key");

-- What came of an action.
ALTER TABLE "decisions"."model_decisions" ADD CONSTRAINT "model_decisions_action_outcome_check"
  CHECK ("action_outcome" IS NULL OR "action_outcome" IN ('sent', 'stale', 'failed'));
