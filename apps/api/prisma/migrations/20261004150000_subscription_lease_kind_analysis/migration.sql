-- A lease of kind `analysis` (_plans/cr-retro/run-analysis-service.md, 6.7): a model analysis of
-- runs, counted apart from the steps' slots.

ALTER TABLE "subscription_leases" DROP CONSTRAINT "subscription_leases_kind_known";
ALTER TABLE "subscription_leases" ADD CONSTRAINT "subscription_leases_kind_known"
  CHECK ("kind" IN ('headless', 'text', 'usage_probe', 'analysis'));
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_max_analysis_range"
  CHECK ("max_analysis" >= 0);
