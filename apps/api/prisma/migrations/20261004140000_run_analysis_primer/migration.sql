-- What an asker tells the analyst besides the question (_plans/cr-retro/run-analysis-service.md,
-- 6.5): a retrospective's brief, a conversation's primer.

-- AlterTable
ALTER TABLE "run_analysis"."analyses" ADD COLUMN "primer" TEXT;
