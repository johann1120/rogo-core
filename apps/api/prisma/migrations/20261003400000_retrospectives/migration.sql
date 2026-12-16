-- The CR retrospectives (_plans/cr-retro/detailed-design.md §5.1).
--
-- Schema `retrospectives`: a person's request to analyse a change request, and the result the
-- analyst posts back, one per request. Change request ids are plain ids.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "retrospectives";

-- CreateTable
CREATE TABLE "retrospectives"."requests" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "reason" VARCHAR(20) NOT NULL DEFAULT 'manual',
    "note" TEXT,
    "requested_by" TEXT NOT NULL,
    "requested_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "as_of" TIMESTAMPTZ NOT NULL,
    "stack" VARCHAR(40) NOT NULL,

    CONSTRAINT "requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retrospectives"."retrospectives" (
    "id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "reason" VARCHAR(20) NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "synopsis" TEXT,
    "findings" JSONB NOT NULL DEFAULT '[]',
    "failure" TEXT,
    "model" TEXT,
    "tokens_total" INTEGER,
    "posted_by_system_id" UUID,
    "posted_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "retrospectives_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "requests_change_request_id_idx" ON "retrospectives"."requests"("change_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "retrospectives_request_id_key" ON "retrospectives"."retrospectives"("request_id");

-- CreateIndex
CREATE INDEX "retrospectives_change_request_id_idx" ON "retrospectives"."retrospectives"("change_request_id");
