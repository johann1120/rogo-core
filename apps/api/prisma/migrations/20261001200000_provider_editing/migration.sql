-- Editing providers and model entries (_plans/llm-provider-design/design.md, D3, D4, D15;
-- implementation plan Phase 1b). Adds only.
--
-- * `providers.keyed`: whether a provider takes a credential. The key stays in the env
--   (`ROGO_PROVIDER_<ID>_KEY`); a routed agent's `auth_mode` follows this (D4). OpenRouter is.
-- * Free-form settings on a provider and an entry, `{ body, headers }`, sent as-is from Phase 2.
-- * `disabled_at`: a provider or entry is disabled, never deleted; a run on it is refused.
-- * The provider and model entry a run, a request and an ask went to (D15). No foreign key:
--   history keeps its own strings, and the ids only tie it to the rows.

ALTER TABLE "providers" ADD COLUMN "keyed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "settings" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN "disabled_at" TIMESTAMPTZ;

ALTER TABLE "model_entries" ADD COLUMN "settings" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN "disabled_at" TIMESTAMPTZ;

ALTER TABLE "agent_sessions" ADD COLUMN "provider" VARCHAR(64),
ADD COLUMN "model_entry_id" UUID;

ALTER TABLE "model_requests" ADD COLUMN "model_entry_id" UUID;

ALTER TABLE "model_asks" ADD COLUMN "provider" VARCHAR(64),
ADD COLUMN "model_entry_id" UUID;

UPDATE "providers" SET "keyed" = true WHERE "id" = 'openrouter';
