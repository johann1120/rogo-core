-- Plans written in Rogo's work units (_plans/plans-in-rogo-work-units.md, Phases 4 and 5).
--
-- `product.plan_checks` (4.3): a plan check kept by its key — customer, repository, plan path, the
-- plan's digest and its context's — with the parsed plan it judged, the dependency edges a filing
-- writes and the findings. Only a check the fit judge answered is kept, so one grid against one
-- context is judged once; `plan_file` files the kept payload by its id, never a caller's grid.
--
-- `product.plan_filings` (5.6): a plan's filing — its identity (customer, repository, plan path,
-- digest) reserved under the customer's product lock, what it filed written last, once. A repeat of
-- a filed plan returns what was filed.
--
-- Additive only, with no back-fill: code that does not know the tables never reads them, so a
-- rollback reverts the code and keeps the rows.

-- CreateTable
CREATE TABLE "product"."plan_checks" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "plan_path" VARCHAR(500) NOT NULL,
    "digest" VARCHAR(80) NOT NULL,
    "context_digest" VARCHAR(80) NOT NULL,
    "grid" JSONB NOT NULL,
    "edges" JSONB NOT NULL,
    "result" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plan_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "plan_checks_key" ON "product"."plan_checks"("customer_id", "repository_id", "plan_path", "digest", "context_digest");

-- CreateIndex
CREATE INDEX "plan_checks_customer_id_id_idx" ON "product"."plan_checks"("customer_id", "id");

-- CreateTable
CREATE TABLE "product"."plan_filings" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "plan_path" VARCHAR(500) NOT NULL,
    "digest" VARCHAR(80) NOT NULL,
    "check_id" UUID NOT NULL,
    "by" VARCHAR(255) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'filing',
    "filed" JSONB,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "filed_at" TIMESTAMPTZ,

    CONSTRAINT "plan_filings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "plan_filings_key" ON "product"."plan_filings"("customer_id", "repository_id", "plan_path", "digest");

-- CreateIndex
CREATE INDEX "plan_filings_customer_id_repository_id_plan_path_idx" ON "product"."plan_filings"("customer_id", "repository_id", "plan_path");
