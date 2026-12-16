-- Improvement suggestions (_plans/tech-debt-from-retros/top-improvements-tool.md, 3.2,
-- arch.improvement-suggestions): one row per suggestion run — who asked, with what, the candidates
-- it gave the model, and its analysis. No state, answer or cost column: those are the analysis's.
-- The one-start-per-scope lease is a shared sweep lease (`shared.sweep_leases`, key
-- `run_insights.improvement_suggestions:<scope>`), not a table of its own (arch.storage-layer #5).
-- Plain ids, no foreign keys, as every run_insights table.

-- CreateTable
CREATE TABLE "run_insights"."improvement_suggestions" (
    "id" UUID NOT NULL,
    "asked_by" VARCHAR(255) NOT NULL,
    "customer_id" UUID,
    "params" JSONB NOT NULL,
    "candidates" JSONB NOT NULL,
    "analysis_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "improvement_suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "improvement_suggestions_customer_id_created_at_idx" ON "run_insights"."improvement_suggestions"("customer_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "improvement_suggestions_analysis_id_idx" ON "run_insights"."improvement_suggestions"("analysis_id");

