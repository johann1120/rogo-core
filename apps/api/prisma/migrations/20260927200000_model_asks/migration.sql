-- Ask: one question put to a model, and how it went
-- (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3b). A new
-- table; no existing one changes.
--
-- Generated with `prisma migrate diff --from-schema <schema before> --to-schema
-- prisma/schema.prisma --script`.
-- CreateTable
CREATE TABLE "model_asks" (
    "id" UUID NOT NULL,
    "purpose" VARCHAR(64) NOT NULL,
    "model" VARCHAR(200) NOT NULL,
    "client_id" UUID,
    "customer_id" UUID,
    "repository_id" UUID,
    "outcome" VARCHAR(20) NOT NULL,
    "repairs" INTEGER NOT NULL DEFAULT 0,
    "tokens_input" INTEGER NOT NULL DEFAULT 0,
    "tokens_output" INTEGER NOT NULL DEFAULT 0,
    "duration_ms" INTEGER NOT NULL,
    "cost_usd" DECIMAL(14,10),
    "correlation_id" VARCHAR(255),
    "prompt" TEXT,
    "reply" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "model_asks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "model_asks_purpose_created_at_idx" ON "model_asks"("purpose", "created_at" DESC);

-- CreateIndex
CREATE INDEX "model_asks_customer_id_idx" ON "model_asks"("customer_id");

