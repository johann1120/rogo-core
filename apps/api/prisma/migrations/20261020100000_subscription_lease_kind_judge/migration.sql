-- A lease of kind `judge`: the obligation judge's run, asked from inside a step that holds its
-- slot, so counted against no slot and never waiting on one.

ALTER TABLE "models"."subscription_leases" DROP CONSTRAINT "subscription_leases_kind_known";
ALTER TABLE "models"."subscription_leases" ADD CONSTRAINT "subscription_leases_kind_known"
  CHECK ("kind" IN ('headless', 'text', 'usage_probe', 'analysis', 'judge'));
