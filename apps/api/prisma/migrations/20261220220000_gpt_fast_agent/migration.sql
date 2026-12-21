-- GPT-6.3 Astra at low effort for the fast steps (`CATALOG_AGENT_IDS.gptFast`).
--
-- 1. The agent row, so the assignments below can name it before the seed runs; the seed then
--    restates it from `seed-agents.ts`.
-- 2. The global rows of the fast steps still on the GPT chain move to it. A row an operator set to
--    another agent stays.
--
-- Data only. Idempotent.

INSERT INTO "agent_execution"."agents"
  ("id", "description", "type", "family", "harness", "model", "mode", "effort", "permission_mode",
   "auth_mode", "context_window", "subscription_fallbacks", "configuration", "is_active",
   "created_at", "updated_at")
VALUES
  ('00000000-0000-4000-8000-00000000004e',
   'Codex on GPT-6.3 Astra at low effort, headless, on the ChatGPT plan, for the fast steps — falls back to Claude Code on Opus 5.5.',
   'model', 'openai', 'codex', 'gpt-6.3-astra', 'headless', 'low', 'bypassPermissions',
   'subscription', 258400,
   '[{"profile":"headless-claude-opus-5-5","effort":"medium"}]'::jsonb,
   '{"parameters":{}}'::jsonb, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

UPDATE "agent_execution"."activity_agents"
SET "agent_id" = '00000000-0000-4000-8000-00000000004e', "updated_at" = CURRENT_TIMESTAMP
WHERE "activity_type" IN ('design_triage', 'planning_triage', 'ask_judge', 'ask')
  AND "scope_level" = 'global'
  AND "scope_id" IS NULL
  AND "agent_id" = '00000000-0000-4000-8000-000000000049';
