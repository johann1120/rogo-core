-- Work item proposals (_plans/monday-ticket-triage.md, 4.0): the project a proposal is filed in as
-- a work item when accepted. Additive and nullable, with no back-fill: every existing proposal
-- keeps null and is decided as before, so a rollback reverts the code and keeps the column.

-- AlterTable
ALTER TABLE "work_tracking"."work_item_proposals" ADD COLUMN "file_in_project_id" UUID;
