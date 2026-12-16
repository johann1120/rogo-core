-- harness-session-modes Phase 1 — `agents.type` says only WHO the agent is:
-- `model | human | system | null`. Mode and harness come from the execution
-- profile the row names, and nowhere else. Every type that used to spell a
-- (mode, harness) pair collapses to `model`; the three no-model types stay.
--
-- `openai_codex` had no creator and no runner — it was registered only so an
-- L3 review had a second model family to route to. dsh (family qwen) is that
-- family now, so the row is deactivated here and no longer seeded; a
-- deactivated row stays visible for anyone who assigned it, and the API's
-- type/profile agreement check names it if they try to run it.
UPDATE "agents" SET "is_active" = false WHERE "type" = 'openai_codex';

UPDATE "agents"
SET "type" = 'model'
WHERE "type" IN (
  'claude_code_headless',
  'claude_code_interactive',
  'claude_web_interactive',
  'dsh_headless',
  'deepseek_headless',
  'openai_codex'
);
