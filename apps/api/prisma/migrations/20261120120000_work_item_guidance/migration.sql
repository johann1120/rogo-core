-- A work item's proposed approach (_plans/plans-in-rogo-work-units.md, 1.1): the steps of the
-- plan phases it was filed from, which design reads as a strong default and may depart from with
-- a reason. Kept apart from `description` (what is needed) so design can tell the requirement from
-- the suggested way to meet it. Only a Request, a Bug or Tech debt takes one (`kindRules`); the
-- service refuses it on the other kinds.
--
-- Additive only, nullable, no default and no back-fill: code that does not know the column never
-- selects it, so a rollback reverts the code and keeps the column and its values.

-- AlterTable
ALTER TABLE "work_tracking"."items" ADD COLUMN     "guidance" TEXT;
