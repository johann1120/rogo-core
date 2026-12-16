-- The Run Analysis Service's store (_plans/cr-retro/run-analysis-service.md, phase 5).
--
-- Schema `run_analysis`: every question asked about runs and its answer, its findings, and the
-- conversations people hold about runs. An analysis's state moves until it ends; an ended
-- analysis and every finding never change (a trigger). Plain ids into `public` and `run_records`.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "run_analysis";

-- CreateTable
CREATE TABLE "run_analysis"."analyses" (
    "id" UUID NOT NULL,
    "asker_kind" VARCHAR(12) NOT NULL,
    "asker" JSONB NOT NULL,
    "customer_id" UUID,
    "change_request_id" UUID,
    "asked_by_activity_id" UUID,
    "conversation_id" UUID,
    "scope_request" JSONB NOT NULL,
    "record_ids" JSONB NOT NULL,
    "analyst" VARCHAR(10) NOT NULL,
    "checks" JSONB,
    "kind" VARCHAR(80),
    "question" TEXT,
    "state" VARCHAR(12) NOT NULL,
    "answer_text" TEXT,
    "answer" JSONB,
    "evidence" JSONB,
    "error" TEXT,
    "model" VARCHAR(100),
    "harness" VARCHAR(50),
    "subscription_link" JSONB,
    "tokens_input" INTEGER,
    "tokens_output" INTEGER,
    "cost_usd" DECIMAL(14,6),
    "duration_ms" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ,
    "ended_at" TIMESTAMPTZ,

    CONSTRAINT "analyses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "run_analysis"."findings" (
    "id" UUID NOT NULL,
    "analysis_id" UUID NOT NULL,
    "record_id" UUID NOT NULL,
    "source" VARCHAR(10) NOT NULL,
    "check_or_kind" VARCHAR(80) NOT NULL,
    "step" VARCHAR(120),
    "category" VARCHAR(40) NOT NULL,
    "target" VARCHAR(40) NOT NULL,
    "severity" VARCHAR(12) NOT NULL,
    "title" TEXT NOT NULL,
    "suggestion" TEXT,
    "fingerprint" CHAR(64) NOT NULL,
    "evidence" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "findings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "run_analysis"."conversations" (
    "id" UUID NOT NULL,
    "asker_kind" VARCHAR(12) NOT NULL,
    "asker" JSONB NOT NULL,
    "customer_id" UUID,
    "change_request_id" UUID,
    "record_ids" JSONB NOT NULL,
    "session_key" VARCHAR(100) NOT NULL,
    "agent_id" UUID,
    "primer" TEXT,
    "state" VARCHAR(12) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "analyses_change_request_id_created_at_idx" ON "run_analysis"."analyses"("change_request_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "analyses_customer_id_created_at_idx" ON "run_analysis"."analyses"("customer_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "analyses_asked_by_activity_id_idx" ON "run_analysis"."analyses"("asked_by_activity_id");

-- CreateIndex
CREATE INDEX "analyses_conversation_id_idx" ON "run_analysis"."analyses"("conversation_id");

-- CreateIndex
CREATE INDEX "analyses_state_idx" ON "run_analysis"."analyses"("state");

-- CreateIndex
CREATE INDEX "findings_analysis_id_idx" ON "run_analysis"."findings"("analysis_id");

-- CreateIndex
CREATE INDEX "findings_record_id_idx" ON "run_analysis"."findings"("record_id");

-- CreateIndex
CREATE INDEX "findings_fingerprint_idx" ON "run_analysis"."findings"("fingerprint");

-- CreateIndex
CREATE INDEX "conversations_change_request_id_idx" ON "run_analysis"."conversations"("change_request_id");

-- AddForeignKey
ALTER TABLE "run_analysis"."findings" ADD CONSTRAINT "findings_analysis_id_fkey" FOREIGN KEY ("analysis_id") REFERENCES "run_analysis"."analyses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written below: Prisma does not model these, so they are no drift. ────────────────

ALTER TABLE "run_analysis"."analyses" ADD CONSTRAINT "analyses_state_check"
  CHECK ("state" IN ('queued', 'running', 'answered', 'failed', 'unavailable'));
ALTER TABLE "run_analysis"."analyses" ADD CONSTRAINT "analyses_analyst_check"
  CHECK ("analyst" IN ('rules', 'model'));

-- An analysis that has ended never changes, and none is deleted; a finding never changes.
CREATE FUNCTION "run_analysis"."keep_ended"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'analyses'
     AND OLD.state IN ('queued', 'running') AND NEW.id = OLD.id
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'run_analysis.%: % refused (an ended analysis and its findings never change)',
    TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "analyses_keep_ended" BEFORE UPDATE OR DELETE ON "run_analysis"."analyses"
  FOR EACH ROW EXECUTE FUNCTION "run_analysis"."keep_ended"();
CREATE TRIGGER "findings_immutable" BEFORE UPDATE OR DELETE ON "run_analysis"."findings"
  FOR EACH ROW EXECUTE FUNCTION "run_analysis"."keep_ended"();
