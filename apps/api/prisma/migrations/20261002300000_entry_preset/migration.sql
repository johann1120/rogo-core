-- A preset is a model entry on an OpenRouter provider (_plans/llm-provider-design/design.md, D8;
-- implementation plan Phase 3): its slug, fallback chain and parameters on the entry, written to
-- OpenRouter through its preset API. Adds only. The two seeded preset entries take their presets'
-- current versions as read from OpenRouter on 2026-10-02 (`config.model` is the chain's first).
ALTER TABLE "model_entries" ADD COLUMN "preset" JSONB;

UPDATE "model_entries"
SET "preset" = '{"slug": "rogo-qwen3-8-flash", "models": ["qwen/qwen3.8-flash", "qwen/qwen3-coder-next", "qwen/qwen3.8-27b"], "parameters": {}}'
WHERE "id" = '00000000-0000-4000-8000-000000000050' AND "served_name" = '@preset/rogo-qwen3-8-flash';

UPDATE "model_entries"
SET "preset" = '{"slug": "rogo-deepseek-v4-flash", "models": ["deepseek/deepseek-v4-flash-0731", "deepseek/deepseek-v4-flash", "deepseek/deepseek-v3.2"], "parameters": {}}'
WHERE "id" = '00000000-0000-4000-8000-000000000051' AND "served_name" = '@preset/rogo-deepseek-v4-flash';
