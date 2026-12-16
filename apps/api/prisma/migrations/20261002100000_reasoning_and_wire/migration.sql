-- Reasoning, wire and the `alibaba` kind (_plans/llm-provider-design/design.md, D1, D5, D6;
-- implementation plan Phase 2). Adds only (the kind check is widened).
--
-- * `providers.wire`: the wire a provider speaks (Chat Completions by default); an entry may
--   name its own (`model_entries.wire`).
-- * `model_entries.levels`: the efforts a model takes, lowest first, in Rogo's seven-rung
--   vocabulary. Empty means not stated: every rung passes through. The seeded entries state all
--   seven (Splash takes `none` … `max`, R37; OpenRouter's `reasoning.effort` does too).

ALTER TABLE "providers" ADD COLUMN "wire" VARCHAR(40) NOT NULL DEFAULT 'chat_completions';
ALTER TABLE "providers" ADD CONSTRAINT "providers_wire_check"
  CHECK ("wire" IN ('chat_completions', 'responses', 'anthropic_messages'));

ALTER TABLE "model_entries" ADD COLUMN "levels" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "wire" VARCHAR(40);
ALTER TABLE "model_entries" ADD CONSTRAINT "model_entries_wire_check"
  CHECK ("wire" IS NULL OR "wire" IN ('chat_completions', 'responses', 'anthropic_messages'));
ALTER TABLE "model_entries" ADD CONSTRAINT "model_entries_levels_check"
  CHECK ("levels" <@ ARRAY['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']::TEXT[]);

UPDATE "model_entries"
SET "levels" = ARRAY['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']::TEXT[]
WHERE "id" IN (
  '00000000-0000-4000-8000-000000000060',
  '00000000-0000-4000-8000-000000000050',
  '00000000-0000-4000-8000-000000000051'
);

-- The `alibaba` kind (Alibaba Cloud Model Studio) and the account settings a kind adds to its
-- requests (R8: the workspace, never the host).
ALTER TABLE "providers" DROP CONSTRAINT "providers_kind_check";
ALTER TABLE "providers" ADD CONSTRAINT "providers_kind_check"
  CHECK ("kind" IN ('openai_compatible', 'openrouter', 'alibaba'));
ALTER TABLE "providers" ADD COLUMN "account" JSONB NOT NULL DEFAULT '{}';
