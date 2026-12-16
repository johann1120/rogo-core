-- Proposed work items (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.1, 1.2).
--
-- A proposal is a work item a System asks a person to file: inert until a person accepts it on the
-- Work items page, when Rogo files the draft as that person with the System as reporter. One row
-- per System and key (the bot's stable name for the change). The accept is written before the
-- filing; one whose filing did not finish keeps no work item until a person files it again.
--
-- An operations System (no customer) proposes into `proposes_for_customer_id`; a customer's System
-- proposes into its own customer, so it never has one. Written by hand where Prisma does not model
-- CHECKs.

-- CreateTable
CREATE TABLE "work_items"."proposals" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "proposed_by_system_id" UUID NOT NULL,
    "proposed_by" VARCHAR(120),
    "key" VARCHAR(200) NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "draft" JSONB NOT NULL,
    "rationale" TEXT NOT NULL,
    "change_request_id" UUID,
    "status" VARCHAR(10) NOT NULL DEFAULT 'pending',
    "decided_by" VARCHAR(255),
    "decided_at" TIMESTAMPTZ,
    "note" TEXT,
    "project_id" UUID,
    "work_item_id" UUID,
    "work_item_ref" VARCHAR(20),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "proposals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "proposals_proposed_by_system_id_key_key" ON "work_items"."proposals"("proposed_by_system_id", "key");

-- CreateIndex
CREATE INDEX "proposals_customer_id_status_idx" ON "work_items"."proposals"("customer_id", "status");

-- The kinds a System may file, the three statuses, a decision exactly when one was made, and a work
-- item only on an accept.
ALTER TABLE "work_items"."proposals" ADD CONSTRAINT "proposals_kind"
  CHECK ("kind" IN ('request', 'bug', 'tech_debt'));
ALTER TABLE "work_items"."proposals" ADD CONSTRAINT "proposals_status"
  CHECK ("status" IN ('pending', 'accepted', 'declined'));
ALTER TABLE "work_items"."proposals" ADD CONSTRAINT "proposals_decided"
  CHECK (("status" = 'pending') = ("decided_at" IS NULL));
ALTER TABLE "work_items"."proposals" ADD CONSTRAINT "proposals_work_item_on_accept"
  CHECK ("work_item_id" IS NULL OR "status" = 'accepted');

-- AlterTable
ALTER TABLE "identity"."systems" ADD COLUMN "proposes_for_customer_id" UUID;

-- A customer's System proposes into its own customer; only an operations System names another.
ALTER TABLE "identity"."systems" ADD CONSTRAINT "systems_proposals_customer"
  CHECK ("customer_id" IS NULL OR "proposes_for_customer_id" IS NULL);
