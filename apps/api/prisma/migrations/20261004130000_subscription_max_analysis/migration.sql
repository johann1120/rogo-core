-- How many model analyses a subscription takes at once (_plans/cr-retro/run-analysis-service.md,
-- 6.7): their `analysis` leases are counted apart from `max_concurrent`, so an analysis never
-- takes or waits on a step's slot.

-- AlterTable
ALTER TABLE "subscriptions" ADD COLUMN "max_analysis" INTEGER NOT NULL DEFAULT 1;
