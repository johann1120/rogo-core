-- The Dispatcher (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c and 8).
--
-- Schema `dispatch`: the switch per customer, the model judgements, what a person dismissed, and
-- what the Dispatcher did. Findings are derived on read and are kept nowhere. Every id pointing
-- outside `dispatch` is a plain id with no foreign key.
-- `work_items.change_request_links.plan_version`: the Epic's plan version a change request started
-- or was restated under, what `plan_moved` compares with; nullable, rows from before have none.
--
-- The CHECKs at the end are written by hand: Prisma does not model them.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "dispatch";

-- AlterTable
ALTER TABLE "work_items"."change_request_links" ADD COLUMN "plan_version" INTEGER;

-- CreateTable
CREATE TABLE "dispatch"."settings" (
    "customer_id" UUID NOT NULL,
    "acts" BOOLEAN NOT NULL DEFAULT false,
    "changed_by" TEXT,
    "changed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("customer_id")
);

-- CreateTable
CREATE TABLE "dispatch"."judgements" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "since_sha" TEXT NOT NULL,
    "head_sha" TEXT NOT NULL,
    "verdict" VARCHAR(20) NOT NULL,
    "reason" VARCHAR(600),
    "redo" VARCHAR(20),
    "note" VARCHAR(2000),
    "ask_id" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "judgements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispatch"."dismissals" (
    "customer_id" UUID NOT NULL,
    "finding_key" VARCHAR(300) NOT NULL,
    "by" TEXT,
    "at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dismissals_pkey" PRIMARY KEY ("customer_id","finding_key")
);

-- CreateTable
CREATE TABLE "dispatch"."actions" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "kind" VARCHAR(30) NOT NULL,
    "change_request_id" UUID,
    "work_item_id" UUID,
    "outcome" VARCHAR(20) NOT NULL,
    "reason" VARCHAR(600),
    "by" TEXT,
    "at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "actions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "judgements_change_request_id_since_sha_head_sha_key" ON "dispatch"."judgements"("change_request_id", "since_sha", "head_sha");

-- CreateIndex
CREATE INDEX "judgements_customer_id_created_at_idx" ON "dispatch"."judgements"("customer_id", "created_at");

-- CreateIndex
CREATE INDEX "actions_customer_id_at_idx" ON "dispatch"."actions"("customer_id", "at");

-- ── By hand: what Prisma does not model ────────────────────────────────────

ALTER TABLE "dispatch"."judgements" ADD CONSTRAINT "judgements_verdict_known"
  CHECK (verdict IN ('affects', 'unaffected', 'unsure', 'failed', 'no_model'));
ALTER TABLE "dispatch"."judgements" ADD CONSTRAINT "judgements_redo_known"
  CHECK (redo IS NULL OR redo IN ('brief', 'design', 'plan', 'implementation'));
ALTER TABLE "dispatch"."actions" ADD CONSTRAINT "actions_kind_known"
  CHECK (kind IN ('start', 'switched_on', 'switched_off'));
ALTER TABLE "dispatch"."actions" ADD CONSTRAINT "actions_outcome_known"
  CHECK (outcome IN ('done', 'refused', 'failed'));
ALTER TABLE "work_items"."change_request_links" ADD CONSTRAINT "change_request_links_plan_version_positive"
  CHECK (plan_version IS NULL OR plan_version > 0);
