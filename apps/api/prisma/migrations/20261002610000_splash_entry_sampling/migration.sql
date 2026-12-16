-- The Splash entry's recommended sampling (implementation plan 5b.6,
-- _docs/model-settings.md): Qwen3.8's thinking-mode values, temperature 1,
-- top_p 0.95, top_k 20, as the seed literal writes on a new row. Only a row
-- still holding no settings is changed: one edited in that environment's UI is
-- its own.
UPDATE "model_entries"
SET "settings" = '{"body": {"temperature": 1, "top_p": 0.95, "top_k": 20}}'::jsonb
WHERE "id" = '00000000-0000-4000-8000-000000000060'
  AND "served_name" = 'incoai/Qwen3.8-27B-Splash'
  AND "settings" = '{}'::jsonb;
