-- ml01 is gone, and with it the Ollama route the headless producing default ran
-- on (`CATALOG_AGENT_IDS.dsh`, Qwen3.8 27B on ml01). The same model now runs on
-- Splash on mac01 (`CATALOG_AGENT_IDS.splash`, _plans/splash-on-mac01.md), and
-- `globalDefaultPolicy` names that row.
--
-- The seed only FILLS a missing assignment and never changes one that exists,
-- so every stack seeded before this change keeps pointing its headless steps at
-- a host that no longer answers. Every row naming the ml01 agent moves to the
-- Splash agent, at every scope and assurance level — nothing can run on ml01
-- any more. A row whose agent_id is NULL is an explicit skip and is left alone.
--
-- Migrations run BEFORE the seed, and a database seeded from a SHA older than
-- the Splash agent (prod, at the time of writing) has rows to move but no
-- Splash row to move them to. So the row is created here when it is missing,
-- with the values of the catalog profile `headless-dsh-splash-qwen3-8`; the
-- seed's upsert rewrites them from the catalog right after, on the same start.
--
-- Data only: no schema change.
INSERT INTO "agents" (
  "id", "description", "type", "family", "configuration", "is_active", "updated_at",
  "harness", "model", "mode", "effort", "max_turns", "max_budget_usd",
  "task_budget_tokens", "permission_mode", "auth_mode", "context_window"
)
SELECT
  '00000000-0000-4000-8000-000000000045',
  'Qwen3.8 27B on Splash on mac01 through DeepSeek Harness, headless.',
  'model', 'qwen', '{"parameters":{}}'::jsonb, true, CURRENT_TIMESTAMP,
  'dsh', 'splash/incoai/Qwen3.8-27B-Splash', 'headless', 'high', 300, NULL,
  3000000, 'bypassPermissions', 'none', 249849
WHERE EXISTS (
  SELECT 1 FROM "activity_agents" WHERE "agent_id" = '00000000-0000-4000-8000-000000000037'
)
ON CONFLICT ("id") DO NOTHING;

UPDATE "activity_agents"
SET "agent_id" = '00000000-0000-4000-8000-000000000045',
    "updated_at" = CURRENT_TIMESTAMP
WHERE "agent_id" = '00000000-0000-4000-8000-000000000037';
