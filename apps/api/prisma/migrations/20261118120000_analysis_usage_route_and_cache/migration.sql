-- How an analysis's model run reached its model, and the cached share of its input
-- (tokens-and-cost-everywhere 5.2, decision dm-18-cr18-analysis-usage-route-and-cache): written in
-- the existing end update with the rest of its usage, so a retrospective splits the analysis's
-- cost by how it actually ran. Both nullable, with no default and no back-fill: an analysis from
-- before reads as unknown, and code from before ignores the columns.

-- AlterTable
ALTER TABLE "run_insights"."analyses" ADD COLUMN "auth_mode" VARCHAR(20),
ADD COLUMN "tokens_cached_input" INTEGER;
