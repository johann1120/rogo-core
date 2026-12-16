-- early-lint-and-lint-limits Phase 4 — `base_verification` is a system activity: the repository's
-- checks on a change request's base (install, lint, typecheck), run beside the design steps.
--
-- 1. Its `activities` row, so the assignment below can name it before the seed runs (migrations
--    run before the seed, which then upserts the row from the registry).
-- 2. Its global assignment to the system agent (`CATALOG_AGENT_IDS.system`), as every system
--    activity has: the seed only fills a missing global row, and a stack seeded before this change
--    would have none. The EXISTS keeps the foreign key satisfied on a database where that agent is
--    missing (a fresh one: the seed creates it, then fills this row itself).
--
-- Data only: no schema change. Idempotent: a second run inserts nothing.

INSERT INTO "change_requests"."activities"
  ("activity_type", "display_name", "description", "mode", "role", "output_shape",
   "context_requirements", "structured_contract", "prompt_template_path", "sort_order",
   "is_active", "created_at")
SELECT 'base_verification', 'Base Verification', NULL, 'system', 'verifier', 'system_result',
       '[]'::jsonb, NULL, NULL,
       (SELECT COALESCE(MAX("sort_order"), 0) + 1 FROM "change_requests"."activities"),
       true, CURRENT_TIMESTAMP
ON CONFLICT ("activity_type") DO NOTHING;

INSERT INTO "agent_execution"."activity_agents"
  ("id", "activity_type", "agent_id", "scope_level", "scope_id", "assurance_level", "source",
   "created_at", "updated_at")
SELECT gen_random_uuid(), 'base_verification', '00000000-0000-4000-8000-000000000012', 'global',
       NULL, NULL, 'operator', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM "agent_execution"."agents" WHERE "id" = '00000000-0000-4000-8000-000000000012')
  AND EXISTS (SELECT 1 FROM "change_requests"."activities" WHERE "activity_type" = 'base_verification')
  AND NOT EXISTS (
    SELECT 1 FROM "agent_execution"."activity_agents"
    WHERE "activity_type" = 'base_verification' AND "scope_level" = 'global'
      AND "scope_id" IS NULL AND "assurance_level" IS NULL
  );
