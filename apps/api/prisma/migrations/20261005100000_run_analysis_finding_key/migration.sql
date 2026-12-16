-- A finding's key (_plans/cr-retro/run-retrospective-service.md, 2.1): what makes it this finding
-- in its step and category. Part of the fingerprint already; kept so `run_findings` can show it
-- and a later analysis can repeat it. Adding a column is not an UPDATE: `findings_immutable`
-- still refuses every change to a row.

-- AlterTable
ALTER TABLE "run_analysis"."findings" ADD COLUMN "key" VARCHAR(200);
