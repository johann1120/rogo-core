-- This provider-backed Ask purpose was removed by 1d6a1aa6a (2026-10-17),
-- when the obligation judge moved to the ChatGPT subscription harness.
-- Existing model asks retain their execution history; no model entries are deleted.
DELETE FROM models.model_uses WHERE use_id = 'ask.obligation_judge';
