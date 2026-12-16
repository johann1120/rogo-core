-- Product management: work items in their own Postgres schema, `pm`
-- (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1).
--
-- Nine new tables; no existing table changes. Every id that points outside
-- `pm` (client, customer, project, repository) is a plain id with no foreign
-- key: org data is read through ports (decision 7).
--
-- Generated with `prisma migrate diff --from-schema <schema before> --to-schema
-- prisma/schema.prisma --script`. The CHECKs at the end are written by hand:
-- Prisma does not model them and ignores them when it diffs, so the next
-- `prisma migrate dev` sees no drift. They are the repo's first CHECKs.
-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "pm";

-- CreateTable
CREATE TABLE "pm"."work_items" (
    "id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "number" INTEGER NOT NULL,
    "initiative_id" UUID,
    "title" VARCHAR(255) NOT NULL,
    "description" TEXT NOT NULL,
    "acceptance_criteria" TEXT,
    "status" VARCHAR(20) NOT NULL DEFAULT 'todo',
    "cancel_reason" VARCHAR(20),
    "duplicate_of_id" UUID,
    "reporter" VARCHAR(255),
    "created_by" VARCHAR(255),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "work_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."work_item_projects" (
    "work_item_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,

    CONSTRAINT "work_item_projects_pkey" PRIMARY KEY ("work_item_id","project_id")
);

-- CreateTable
CREATE TABLE "pm"."work_item_functional_areas" (
    "work_item_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "functional_area_id" VARCHAR(64) NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "work_item_functional_areas_pkey" PRIMARY KEY ("work_item_id","repository_id","functional_area_id")
);

-- CreateTable
CREATE TABLE "pm"."initiatives" (
    "work_item_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL DEFAULT 'initiative',
    "success_measure" TEXT,

    CONSTRAINT "initiatives_pkey" PRIMARY KEY ("work_item_id")
);

-- CreateTable
CREATE TABLE "pm"."epics" (
    "work_item_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL DEFAULT 'epic',
    "out_of_scope" TEXT,

    CONSTRAINT "epics_pkey" PRIMARY KEY ("work_item_id")
);

-- CreateTable
CREATE TABLE "pm"."requests" (
    "work_item_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL DEFAULT 'request',
    "request_type" VARCHAR(20),
    "why" TEXT,

    CONSTRAINT "requests_pkey" PRIMARY KEY ("work_item_id")
);

-- CreateTable
CREATE TABLE "pm"."bugs" (
    "work_item_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL DEFAULT 'bug',
    "severity" VARCHAR(20) NOT NULL DEFAULT 'medium',
    "expected" TEXT NOT NULL,
    "steps" TEXT,
    "environment" VARCHAR(255),
    "evidence" TEXT,

    CONSTRAINT "bugs_pkey" PRIMARY KEY ("work_item_id")
);

-- CreateTable
CREATE TABLE "pm"."tech_debt" (
    "work_item_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL DEFAULT 'tech_debt',
    "cost" TEXT NOT NULL,
    "proposed_fix" TEXT,
    "found_in" VARCHAR(255),
    "category" VARCHAR(20),

    CONSTRAINT "tech_debt_pkey" PRIMARY KEY ("work_item_id")
);

-- CreateTable
CREATE TABLE "pm"."work_item_counters" (
    "customer_id" UUID NOT NULL,
    "last" INTEGER NOT NULL,

    CONSTRAINT "work_item_counters_pkey" PRIMARY KEY ("customer_id")
);

-- CreateIndex
CREATE INDEX "work_items_customer_id_kind_idx" ON "pm"."work_items"("customer_id", "kind");

-- CreateIndex
CREATE INDEX "work_items_initiative_id_idx" ON "pm"."work_items"("initiative_id");

-- CreateIndex
CREATE INDEX "work_items_duplicate_of_id_idx" ON "pm"."work_items"("duplicate_of_id");

-- CreateIndex
CREATE UNIQUE INDEX "work_items_customer_id_number_key" ON "pm"."work_items"("customer_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "work_items_id_kind_key" ON "pm"."work_items"("id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "work_item_functional_areas_work_item_id_position_key" ON "pm"."work_item_functional_areas"("work_item_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "initiatives_work_item_id_kind_key" ON "pm"."initiatives"("work_item_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "epics_work_item_id_kind_key" ON "pm"."epics"("work_item_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "requests_work_item_id_kind_key" ON "pm"."requests"("work_item_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "bugs_work_item_id_kind_key" ON "pm"."bugs"("work_item_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "tech_debt_work_item_id_kind_key" ON "pm"."tech_debt"("work_item_id", "kind");

-- AddForeignKey
ALTER TABLE "pm"."work_items" ADD CONSTRAINT "work_items_initiative_id_fkey" FOREIGN KEY ("initiative_id") REFERENCES "pm"."work_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."work_items" ADD CONSTRAINT "work_items_duplicate_of_id_fkey" FOREIGN KEY ("duplicate_of_id") REFERENCES "pm"."work_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."work_item_projects" ADD CONSTRAINT "work_item_projects_work_item_id_fkey" FOREIGN KEY ("work_item_id") REFERENCES "pm"."work_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."work_item_functional_areas" ADD CONSTRAINT "work_item_functional_areas_work_item_id_fkey" FOREIGN KEY ("work_item_id") REFERENCES "pm"."work_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."initiatives" ADD CONSTRAINT "initiatives_work_item_id_kind_fkey" FOREIGN KEY ("work_item_id", "kind") REFERENCES "pm"."work_items"("id", "kind") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."epics" ADD CONSTRAINT "epics_work_item_id_kind_fkey" FOREIGN KEY ("work_item_id", "kind") REFERENCES "pm"."work_items"("id", "kind") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."requests" ADD CONSTRAINT "requests_work_item_id_kind_fkey" FOREIGN KEY ("work_item_id", "kind") REFERENCES "pm"."work_items"("id", "kind") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."bugs" ADD CONSTRAINT "bugs_work_item_id_kind_fkey" FOREIGN KEY ("work_item_id", "kind") REFERENCES "pm"."work_items"("id", "kind") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."tech_debt" ADD CONSTRAINT "tech_debt_work_item_id_kind_fkey" FOREIGN KEY ("work_item_id", "kind") REFERENCES "pm"."work_items"("id", "kind") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── By hand: what Prisma does not model ────────────────────────────────────

-- Only an Epic has an Initiative.
ALTER TABLE "pm"."work_items" ADD CONSTRAINT "work_items_initiative_only_on_epic"
  CHECK (initiative_id IS NULL OR kind = 'epic');

-- A cancel reason exactly when canceled.
ALTER TABLE "pm"."work_items" ADD CONSTRAINT "work_items_cancel_reason_when_canceled"
  CHECK ((status = 'canceled') = (cancel_reason IS NOT NULL));

-- The work item it duplicates exactly when the reason is duplicate.
ALTER TABLE "pm"."work_items" ADD CONSTRAINT "work_items_duplicate_of_when_duplicate"
  CHECK ((duplicate_of_id IS NOT NULL) = (cancel_reason IS NOT DISTINCT FROM 'duplicate'));

-- Can't reproduce is a Bug's reason only.
ALTER TABLE "pm"."work_items" ADD CONSTRAINT "work_items_cannot_reproduce_only_on_bug"
  CHECK (cancel_reason IS DISTINCT FROM 'cannot_reproduce' OR kind = 'bug');

-- Nothing duplicates itself.
ALTER TABLE "pm"."work_items" ADD CONSTRAINT "work_items_not_duplicate_of_self"
  CHECK (duplicate_of_id <> id);

-- Each kind's own table holds rows of that kind only; with the (id, kind)
-- foreign key, a row can belong only to a work item of its kind.
ALTER TABLE "pm"."initiatives" ADD CONSTRAINT "initiatives_kind" CHECK (kind = 'initiative');
ALTER TABLE "pm"."epics" ADD CONSTRAINT "epics_kind" CHECK (kind = 'epic');
ALTER TABLE "pm"."requests" ADD CONSTRAINT "requests_kind" CHECK (kind = 'request');
ALTER TABLE "pm"."bugs" ADD CONSTRAINT "bugs_kind" CHECK (kind = 'bug');
ALTER TABLE "pm"."tech_debt" ADD CONSTRAINT "tech_debt_kind" CHECK (kind = 'tech_debt');
