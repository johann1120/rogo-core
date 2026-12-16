-- The proposal a work item was filed from (_plans/work-tracking-agent-interface.md, 2.4):
-- `explain_work_item` reads a work item's proposal by its work item id, so the column is indexed.

-- CreateIndex
CREATE INDEX "proposals_work_item_id_idx" ON "work_items"."proposals"("work_item_id");
