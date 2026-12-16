-- Chains: a change request after any other, a work item after another, each with a note; and
-- what a change request was written against (_plans/initiatives-and-epics/detailed-design-stage4.md,
-- 7a and 7b).
--
-- `change_request_order`: one row per "this change request comes after that one", the one source
-- of every order between change requests. It replaces `change_request_links.after`, a JSON list
-- of the same work item's CR ids: every id of every list is copied into a row here, `source`
-- 'plan' where the link's source is change request intake and 'manual' otherwise, then the column
-- and its CHECKs go. Both ids are the CR workflow's, so plain ids with no foreign key.
-- `work_item_order`: one row per "this work item comes after that one". Cascade on the later,
-- RESTRICT on the earlier: a work item something comes after is not deleted.
-- `change_requests`: `brief_sha`, `base_sha`, `started_by`, `carried`, each nullable: rows from
-- before this migration have none.
--
-- The CHECKs at the end are written by hand: Prisma does not model them and ignores them when it
-- diffs.

-- CreateTable
CREATE TABLE "work_items"."change_request_order" (
    "change_request_id" UUID NOT NULL,
    "after_id" UUID NOT NULL,
    "note" VARCHAR(2000),
    "source" VARCHAR(20) NOT NULL,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "change_request_order_pkey" PRIMARY KEY ("change_request_id","after_id")
);

-- CreateTable
CREATE TABLE "work_items"."work_item_order" (
    "work_item_id" UUID NOT NULL,
    "after_work_item_id" UUID NOT NULL,
    "note" VARCHAR(2000),
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "work_item_order_pkey" PRIMARY KEY ("work_item_id","after_work_item_id")
);

-- CreateIndex
CREATE INDEX "change_request_order_after_id_idx" ON "work_items"."change_request_order"("after_id");

-- CreateIndex
CREATE INDEX "work_item_order_after_work_item_id_idx" ON "work_items"."work_item_order"("after_work_item_id");

-- AddForeignKey
ALTER TABLE "work_items"."work_item_order" ADD CONSTRAINT "work_item_order_work_item_id_fkey" FOREIGN KEY ("work_item_id") REFERENCES "work_items"."items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_items"."work_item_order" ADD CONSTRAINT "work_item_order_after_work_item_id_fkey" FOREIGN KEY ("after_work_item_id") REFERENCES "work_items"."items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "change_requests" ADD COLUMN "brief_sha" VARCHAR(64),
ADD COLUMN "base_sha" VARCHAR(64),
ADD COLUMN "started_by" VARCHAR(255),
ADD COLUMN "carried" JSONB;

-- ── By hand: the move of `after` ───────────────────────────────────────────

INSERT INTO "work_items"."change_request_order"
  ("change_request_id", "after_id", "source", "created_at", "updated_at")
SELECT
  l.change_request_id,
  a.value::uuid,
  CASE WHEN l.source_feature = 'cr-intake' THEN 'plan' ELSE 'manual' END,
  l.created_at,
  l.created_at
FROM "work_items"."change_request_links" l
CROSS JOIN LATERAL jsonb_array_elements_text(l."after") AS a(value)
WHERE a.value <> l.change_request_id::text
ON CONFLICT DO NOTHING;

ALTER TABLE "work_items"."change_request_links" DROP CONSTRAINT "change_request_links_not_after_itself";
ALTER TABLE "work_items"."change_request_links" DROP CONSTRAINT "change_request_links_after_array";
ALTER TABLE "work_items"."change_request_links" DROP COLUMN "after";

-- ── By hand: what Prisma does not model ────────────────────────────────────

-- Nothing comes after itself.
ALTER TABLE "work_items"."change_request_order" ADD CONSTRAINT "change_request_order_not_after_itself"
  CHECK (change_request_id <> after_id);
ALTER TABLE "work_items"."work_item_order" ADD CONSTRAINT "work_item_order_not_after_itself"
  CHECK (work_item_id <> after_work_item_id);

-- Who wrote an order row: an intake or a rework's plan, or a person.
ALTER TABLE "work_items"."change_request_order" ADD CONSTRAINT "change_request_order_source_known"
  CHECK (source IN ('plan', 'manual'));
