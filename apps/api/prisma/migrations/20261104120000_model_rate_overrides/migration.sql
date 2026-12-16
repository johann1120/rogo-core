-- Model rate overrides (CR-14): an operator's USD-per-token rates for one exact model id, which a
-- subscription request on it is priced at as an API-equivalent estimate, over the reviewed rate
-- snapshot. One row per model; clearing it deletes the row. Global, beside `models.model_uses`,
-- with no foreign key: the id is the one a harness reports, and needs no provider row.
--
-- Additive only, with no down migration: code that does not know the table never reads it, so a
-- rollback reverts the code and keeps the table and its rows. One CREATE TABLE in the migration's
-- own transaction: a failure leaves no table behind (the failed `_prisma_migrations` record is
-- resolved as `_docs/deploy.md`, "A failed migration", says). On a new, empty table nothing is
-- waited on, so no lock_timeout is set.
--
-- Written by hand on top of Prisma's DDL — keep it when the schema is ever re-baselined: the CHECK
-- constraint keeping each rate between 0 and 1000 USD per token, which Prisma does not model.

-- CreateTable
CREATE TABLE "models"."model_rate_overrides" (
    "model" VARCHAR(200) NOT NULL,
    "prompt" DECIMAL(16,12) NOT NULL,
    "completion" DECIMAL(16,12) NOT NULL,
    "cache_read" DECIMAL(16,12),
    "updated_by" VARCHAR(255) NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "model_rate_overrides_pkey" PRIMARY KEY ("model"),
    CONSTRAINT "model_rate_overrides_rates_check" CHECK (
        "prompt" BETWEEN 0 AND 1000
        AND "completion" BETWEEN 0 AND 1000
        AND ("cache_read" IS NULL OR "cache_read" BETWEEN 0 AND 1000)
    )
);
