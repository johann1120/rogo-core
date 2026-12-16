-- What a model takes of its kind's settings, as its provider publishes it
-- (implementation plan 5b.3: OpenRouter's `supported_parameters`). A JSON list
-- of keys; null means the provider publishes nothing and the kind's whole set
-- holds. Add-only (D16).
ALTER TABLE "model_entries" ADD COLUMN "supported_settings" JSONB;
