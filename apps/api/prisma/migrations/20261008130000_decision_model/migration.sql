-- The decision model (_plans/jev/jev-pilots-implementation.md 2.1, 2.2).
--
-- The `typesafe` provider kind and the `system_one` wire join the app's sets
-- (`providerKindSchema`, `wireSchema`), so both wire checks and the kind check widen.
--
-- Schema `decisions`: `model_decisions`, one typed question set put to a decision model through
-- `decide()`, claimed `pending` by (purpose, subject) before the call — the purpose, its
-- question version and declared mode, the answering model, its entry and version, every attempt,
-- the scope (client, customer, repository, change request: plain ids), the questions as sent and
-- the answers, tokens, duration, cost, the scrubbed state summary (and the whole state only with
-- CAPTURE_AGENT_CONTENT); `decision_labels`, one label per (decision, question, source).
-- Prisma does not model the CHECKs at the end.

ALTER TABLE "providers" DROP CONSTRAINT "providers_kind_check";
ALTER TABLE "providers" ADD CONSTRAINT "providers_kind_check"
  CHECK ("kind" IN ('openai_compatible', 'openrouter', 'alibaba', 'ollama', 'typesafe'));

ALTER TABLE "providers" DROP CONSTRAINT "providers_wire_check";
ALTER TABLE "providers" ADD CONSTRAINT "providers_wire_check"
  CHECK ("wire" IN ('chat_completions', 'responses', 'anthropic_messages', 'system_one'));

ALTER TABLE "model_entries" DROP CONSTRAINT "model_entries_wire_check";
ALTER TABLE "model_entries" ADD CONSTRAINT "model_entries_wire_check"
  CHECK ("wire" IS NULL OR "wire" IN ('chat_completions', 'responses', 'anthropic_messages', 'system_one'));
-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "decisions";

-- CreateTable
CREATE TABLE "decisions"."model_decisions" (
    "id" UUID NOT NULL,
    "purpose" VARCHAR(64) NOT NULL,
    "question_version" INTEGER NOT NULL,
    "model" VARCHAR(200),
    "provider" VARCHAR(64),
    "model_entry_id" UUID,
    "model_version" VARCHAR(100),
    "attempts" JSONB NOT NULL DEFAULT '[]',
    "client_id" UUID,
    "customer_id" UUID,
    "repository_id" UUID,
    "change_request_id" UUID,
    "subject_kind" VARCHAR(40) NOT NULL,
    "subject_key" VARCHAR(500) NOT NULL,
    "mode" VARCHAR(10) NOT NULL,
    "outcome" VARCHAR(10) NOT NULL DEFAULT 'pending',
    "questions" JSONB NOT NULL,
    "answers" JSONB,
    "tokens_input" INTEGER NOT NULL DEFAULT 0,
    "duration_ms" INTEGER,
    "cost_usd" DECIMAL(14,10),
    "correlation_id" VARCHAR(255),
    "state_summary" VARCHAR(1000) NOT NULL,
    "state" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ,

    CONSTRAINT "model_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "decisions"."decision_labels" (
    "decision_id" UUID NOT NULL,
    "question_id" VARCHAR(100) NOT NULL,
    "source" VARCHAR(10) NOT NULL,
    "value" JSONB NOT NULL,
    "labelled_by" VARCHAR(255) NOT NULL,
    "labelled_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "decision_labels_pkey" PRIMARY KEY ("decision_id","question_id","source")
);

-- CreateIndex
CREATE INDEX "model_decisions_purpose_created_at_idx" ON "decisions"."model_decisions"("purpose", "created_at" DESC);

-- CreateIndex
CREATE INDEX "model_decisions_change_request_id_subject_kind_idx" ON "decisions"."model_decisions"("change_request_id", "subject_kind");

-- CreateIndex
CREATE UNIQUE INDEX "model_decisions_purpose_subject_kind_subject_key_key" ON "decisions"."model_decisions"("purpose", "subject_kind", "subject_key");

-- AddForeignKey
ALTER TABLE "decisions"."decision_labels" ADD CONSTRAINT "decision_labels_decision_id_fkey" FOREIGN KEY ("decision_id") REFERENCES "decisions"."model_decisions"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- What the app reads back: a declared mode, an outcome and a label source it knows.
ALTER TABLE "decisions"."model_decisions" ADD CONSTRAINT "model_decisions_mode_check"
  CHECK ("mode" IN ('shadow', 'advise'));
ALTER TABLE "decisions"."model_decisions" ADD CONSTRAINT "model_decisions_outcome_check"
  CHECK ("outcome" IN ('pending', 'ok', 'timeout', 'failed'));
ALTER TABLE "decisions"."decision_labels" ADD CONSTRAINT "decision_labels_source_check"
  CHECK ("source" IN ('person', 'outcome', 'weak'));
