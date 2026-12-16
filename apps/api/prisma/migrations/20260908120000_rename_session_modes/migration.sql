-- harness-session-modes Phase 0 — the three execution modes are named after who
-- starts the session: `auto_session` (Rogo starts it, the person answers in the
-- UI) and `user_session` (the person starts it in their own editor). The catalog
-- ids in core/domain/profile-catalog.ts follow, so every stored id does too:
--
--   system-session-*  →  auto-session-*
--   own-session-*     →  user-session-*
--
-- Two columns hold a profile id: the agent row's JSONB `configuration.profile`
-- and the per-assignment override `activity_agents.profile_id`. Both are plain
-- strings by design (the catalog is code, not a table), so this is a data
-- migration, not a schema change.
UPDATE "agents"
SET "configuration" = jsonb_set(
  "configuration",
  '{profile}',
  to_jsonb(replace("configuration"->>'profile', 'system-session-', 'auto-session-'))
)
WHERE "configuration"->>'profile' LIKE 'system-session-%';

UPDATE "agents"
SET "configuration" = jsonb_set(
  "configuration",
  '{profile}',
  to_jsonb(replace("configuration"->>'profile', 'own-session-', 'user-session-'))
)
WHERE "configuration"->>'profile' LIKE 'own-session-%';

UPDATE "activity_agents"
SET "profile_id" = replace("profile_id", 'system-session-', 'auto-session-')
WHERE "profile_id" LIKE 'system-session-%';

UPDATE "activity_agents"
SET "profile_id" = replace("profile_id", 'own-session-', 'user-session-')
WHERE "profile_id" LIKE 'own-session-%';
