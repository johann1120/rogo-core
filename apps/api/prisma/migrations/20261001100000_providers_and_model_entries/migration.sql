-- Providers and model entries (_plans/llm-provider-design/design.md, D1–D4, D14;
-- implementation plan Phase 1a).
--
-- A provider is a row (id, kind, URL); a model entry is one model on one provider; an agent
-- names an entry. This migration only adds: the two tables, `agents.model_entry_id`, the
-- default rows, and each routed agent pointed at its entry. `agents.model` stays written, so the
-- phase reverts as code alone.
--
-- Default rows, the same ids the seed upserts (`prisma/seed-agents.ts`):
--   * the Splash and OpenRouter providers, with no URL — a URL is per box, and the seed copies a
--     box's `ROGO_PROVIDER_<ID>_URL` into an empty row once;
--   * the Splash entry;
--   * one entry per Preset row on a provider that has a row: entry id = preset id, label =
--     preset name (agents are named after it today, so none is renamed), the first by name when
--     two presets name one model.
-- An env provider with no row (ml01's `ollama`) gets none and is unused (D14).

-- AlterTable
ALTER TABLE "agents" ADD COLUMN     "model_entry_id" UUID;

-- CreateTable
CREATE TABLE "providers" (
    "id" VARCHAR(64) NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "base_url" VARCHAR(500),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_entries" (
    "id" UUID NOT NULL,
    "provider_id" VARCHAR(64) NOT NULL,
    "served_name" VARCHAR(255) NOT NULL,
    "label" VARCHAR(255) NOT NULL,
    "family" VARCHAR(64),
    "context_window" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "model_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "model_entries_provider_id_served_name_key" ON "model_entries"("provider_id", "served_name");

-- CreateIndex
CREATE INDEX "agents_model_entry_id_idx" ON "agents"("model_entry_id");

-- AddForeignKey
ALTER TABLE "agents" ADD CONSTRAINT "agents_model_entry_id_fkey" FOREIGN KEY ("model_entry_id") REFERENCES "model_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_entries" ADD CONSTRAINT "model_entries_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A provider id is the middle of its credential variable, `ROGO_PROVIDER_<ID>_KEY`.
ALTER TABLE "providers" ADD CONSTRAINT "providers_id_check" CHECK ("id" ~ '^[a-z0-9_]+$');
ALTER TABLE "providers" ADD CONSTRAINT "providers_kind_check" CHECK ("kind" IN ('openai_compatible', 'openrouter'));
ALTER TABLE "providers" ADD CONSTRAINT "providers_base_url_check" CHECK ("base_url" IS NULL OR "base_url" ~ '^https?://');

INSERT INTO "providers" ("id", "kind", "updated_at")
VALUES ('splash', 'openai_compatible', CURRENT_TIMESTAMP),
       ('openrouter', 'openrouter', CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

INSERT INTO "model_entries" ("id", "provider_id", "served_name", "label", "family", "context_window", "updated_at")
VALUES ('00000000-0000-4000-8000-000000000060', 'splash', 'incoai/Qwen3.8-27B-Splash',
        'incoai/Qwen3.8-27B-Splash', 'qwen', 249849, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

INSERT INTO "model_entries" ("id", "provider_id", "served_name", "label", "family", "context_window", "updated_at")
SELECT DISTINCT ON (p."model")
       p."id",
       split_part(p."model", '/', 1),
       substr(p."model", strpos(p."model", '/') + 1),
       p."name",
       p."family",
       p."context_window",
       CURRENT_TIMESTAMP
FROM "presets" p
WHERE strpos(p."model", '/') > 1
  AND length(p."model") > strpos(p."model", '/')
  AND EXISTS (SELECT 1 FROM "providers" pr WHERE pr."id" = split_part(p."model", '/', 1))
ORDER BY p."model", p."name"
ON CONFLICT DO NOTHING;

-- Every routed agent whose model is an entry's key runs that entry.
UPDATE "agents" a
SET "model_entry_id" = e."id"
FROM "model_entries" e
WHERE a."model_entry_id" IS NULL
  AND a."harness" <> 'claude_code'
  AND a."model" = e."provider_id" || '/' || e."served_name";
