-- The `ollama` provider kind (implementation plan 6.3, design D1): Ollama over
-- its OpenAI-compatible endpoint, its window read from its own `/api/show`.
-- The kind set is the app's (`providerKindSchema`); the check keeps a row the
-- app cannot read out of the table.
ALTER TABLE "providers" DROP CONSTRAINT "providers_kind_check";
ALTER TABLE "providers" ADD CONSTRAINT "providers_kind_check"
  CHECK ("kind" IN ('openai_compatible', 'openrouter', 'alibaba', 'ollama'));
