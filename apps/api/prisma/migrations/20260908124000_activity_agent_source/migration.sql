-- admin-ui-execution-and-defaults Phase 0 — who wrote this assignment row:
-- 'operator' (an admin edit, the default) or 'architect' (the solution
-- architect's implementation-profile pick, written on approval by Phase 7).
-- Existing rows are all operator edits — the default backfills them for free.
ALTER TABLE "activity_agents" ADD COLUMN "source" VARCHAR(20) NOT NULL DEFAULT 'operator';
