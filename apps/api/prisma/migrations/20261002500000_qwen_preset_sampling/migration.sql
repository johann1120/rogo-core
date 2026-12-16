-- The Qwen preset's recommended sampling (_docs/model-settings.md; operator, 2026-10-02):
-- temperature 1, top_p 0.95, top_k 20 on the seeded preset entry, so every environment's
-- boot sync writes the same version to the shared OpenRouter preset rather than writing
-- back the one before. Only a row still holding no parameters is changed: one edited in
-- that environment's UI is its own.
UPDATE "model_entries"
SET "preset" = jsonb_set("preset", '{parameters}', '{"temperature": 1, "top_p": 0.95, "top_k": 20}')
WHERE "id" = '00000000-0000-4000-8000-000000000050'
  AND "served_name" = '@preset/rogo-qwen3-8-flash'
  AND "preset" -> 'parameters' = '{}'::jsonb;
