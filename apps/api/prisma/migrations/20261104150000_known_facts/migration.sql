-- Known facts (_plans/design-review-rework/verified-review-cycle.md, Phase 10;
-- _docs/features/known-facts.md): a claim refuted with a document as its evidence, proposed as a
-- fact for a person to accept, delivered by functional area to later change requests, handed to
-- the change request that writes it into the target repository's `_rogo/facts/<area>.md`, and
-- flagged for retirement once its own source stops saying it. The governance domain's first table,
-- in its own schema (rule.tables-live-in-their-domain-schema). One row per repository +
-- functional area + fact key. Plain ids, no foreign keys into other schemas.
--
-- Additive only, with no down migration: code that does not know the table never reads it, so a
-- rollback reverts the code and keeps the schema, the table and its rows. Prisma runs the file in
-- one transaction: a failure leaves nothing behind but the failed `_prisma_migrations` record,
-- resolved as `_docs/deploy.md`, "A failed migration", says. On a new, empty table nothing is
-- waited on, so no lock_timeout is set.
--
-- Written by hand on top of Prisma's DDL — keep it when the schema is ever re-baselined: the CHECKs
-- on `status` and `handoff_state`, which Prisma does not model.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "governance";

-- CreateTable
CREATE TABLE "governance"."known_facts" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "functional_area" VARCHAR(120) NOT NULL,
    "fact_key" VARCHAR(120) NOT NULL,
    "statement" TEXT NOT NULL,
    "source" JSONB NOT NULL,
    "origin" JSONB NOT NULL,
    "origin_change_request_id" UUID NOT NULL,
    "status" VARCHAR(32) NOT NULL,
    "decided_by" VARCHAR(255),
    "decided_at" TIMESTAMPTZ,
    "retirement" JSONB,
    "retirement_change_request_id" UUID,
    "handoff_state" VARCHAR(16) NOT NULL,
    "handoff_change_request_id" UUID,
    "handoff" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "known_facts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "known_facts_status_check" CHECK (
        "status" IN ('proposed', 'accepted', 'declined', 'retirement_flagged', 'retired')
    ),
    CONSTRAINT "known_facts_handoff_state_check" CHECK (
        "handoff_state" IN ('none', 'pending', 'claimed', 'persisted')
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "known_facts_repository_id_functional_area_fact_key_key" ON "governance"."known_facts"("repository_id", "functional_area", "fact_key");

-- CreateIndex
CREATE INDEX "known_facts_repository_id_status_idx" ON "governance"."known_facts"("repository_id", "status");

-- CreateIndex
CREATE INDEX "known_facts_origin_change_request_id_idx" ON "governance"."known_facts"("origin_change_request_id");

-- CreateIndex
CREATE INDEX "known_facts_retirement_change_request_id_idx" ON "governance"."known_facts"("retirement_change_request_id");

-- CreateIndex
CREATE INDEX "known_facts_handoff_change_request_id_idx" ON "governance"."known_facts"("handoff_change_request_id");
