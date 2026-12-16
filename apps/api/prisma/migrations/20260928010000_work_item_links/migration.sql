-- A work item's change requests and an Epic's plan
-- (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4d).
--
-- Two new tables in `work_items`; no existing table changes.
-- `change_request_links`: the CRs of a work item, in its order. The CR is the
-- CR workflow's, so its id and its repository's are plain ids with no foreign
-- key; the link's foreign key to its work item is RESTRICT, which backs "a
-- work item with change requests is not deleted".
-- `epic_plans`: an Epic's plan, every version kept; it goes with its Epic.
--
-- The CHECKs at the end are written by hand: Prisma does not model them and
-- ignores them when it diffs.

-- CreateTable
CREATE TABLE "work_items"."change_request_links" (
    "work_item_id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "covers" JSONB NOT NULL DEFAULT '[]',
    "after" JSONB NOT NULL DEFAULT '[]',
    "source_feature" VARCHAR(40),
    "source_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "change_request_links_pkey" PRIMARY KEY ("work_item_id","change_request_id")
);

-- CreateTable
CREATE TABLE "work_items"."epic_plans" (
    "work_item_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "plan" JSONB NOT NULL,
    "source_feature" VARCHAR(40),
    "source_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "epic_plans_pkey" PRIMARY KEY ("work_item_id","version")
);

-- CreateIndex
CREATE UNIQUE INDEX "change_request_links_change_request_id_key" ON "work_items"."change_request_links"("change_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "change_request_links_work_item_id_position_key" ON "work_items"."change_request_links"("work_item_id", "position");

-- AddForeignKey
ALTER TABLE "work_items"."change_request_links" ADD CONSTRAINT "change_request_links_work_item_id_fkey" FOREIGN KEY ("work_item_id") REFERENCES "work_items"."items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_items"."epic_plans" ADD CONSTRAINT "epic_plans_work_item_id_fkey" FOREIGN KEY ("work_item_id") REFERENCES "work_items"."items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── By hand: what Prisma does not model ────────────────────────────────────

-- Positions and versions count from 1.
ALTER TABLE "work_items"."change_request_links" ADD CONSTRAINT "change_request_links_position_positive"
  CHECK (position > 0);
ALTER TABLE "work_items"."epic_plans" ADD CONSTRAINT "epic_plans_version_positive"
  CHECK (version > 0);

-- The lines it covers and the CRs it comes after are lists; a plan is an object.
ALTER TABLE "work_items"."change_request_links" ADD CONSTRAINT "change_request_links_covers_array"
  CHECK (jsonb_typeof(covers) = 'array');
ALTER TABLE "work_items"."change_request_links" ADD CONSTRAINT "change_request_links_after_array"
  CHECK (jsonb_typeof("after") = 'array');
ALTER TABLE "work_items"."epic_plans" ADD CONSTRAINT "epic_plans_plan_object"
  CHECK (jsonb_typeof(plan) = 'object');

-- A change request never comes after itself.
ALTER TABLE "work_items"."change_request_links" ADD CONSTRAINT "change_request_links_not_after_itself"
  CHECK (NOT ("after" @> jsonb_build_array(change_request_id::text)));

-- A source's id only with the feature it belongs to.
ALTER TABLE "work_items"."change_request_links" ADD CONSTRAINT "change_request_links_source_whole"
  CHECK (source_id IS NULL OR source_feature IS NOT NULL);
ALTER TABLE "work_items"."epic_plans" ADD CONSTRAINT "epic_plans_source_whole"
  CHECK (source_id IS NULL OR source_feature IS NOT NULL);
