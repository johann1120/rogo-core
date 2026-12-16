-- Bench runs (_plans/post-deploy-bench.md 3.1): one suite of the bench on this stack, run by the api
-- as a child process, started by rogo-admin after a develop deploy, by a person through the
-- `bench_*` tools, or over `/api/dev/bench/runs`. One row per run; `idempotency_key` is unique, so a
-- repeated start answers the first run. The report stays on disk under `$DATA_DIR/bench/<id>/`; the
-- row names its paths. `cr_ids` / `intake_ids` are what the run made, which a cancel cancels. Plain
-- ids, no foreign keys.
--
-- Additive only, with no down migration: code that does not know the table never reads it, so a
-- rollback reverts the code and keeps the table. On a new, empty table nothing is waited on, so no
-- lock_timeout is set.
--
-- Written by hand on top of Prisma's DDL — keep it when the schema is ever re-baselined: the CHECKs
-- on `status` and `verdict`, which Prisma does not model.

-- CreateTable
CREATE TABLE "run_insights"."bench_runs" (
    "id" VARCHAR(64) NOT NULL,
    "idempotency_key" VARCHAR(200) NOT NULL,
    "stack" VARCHAR(40) NOT NULL,
    "suite" VARCHAR(40) NOT NULL,
    "sha" VARCHAR(64),
    "build_id" VARCHAR(200),
    "digests" JSONB NOT NULL DEFAULT '{}',
    "profile" VARCHAR(64),
    "label" VARCHAR(64),
    "required_by" VARCHAR(10),
    "status" VARCHAR(16) NOT NULL,
    "verdict" VARCHAR(16),
    "decided_by" TEXT,
    "reason" TEXT,
    "comparison_key" TEXT,
    "reference_run_id" VARCHAR(64),
    "report_json" TEXT,
    "report_markdown" TEXT,
    "cr_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "intake_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "pid" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ,
    "finished_at" TIMESTAMPTZ,

    CONSTRAINT "bench_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bench_runs_status_check" CHECK (
        "status" IN ('queued', 'running', 'done', 'cancelled', 'superseded', 'error')
    ),
    CONSTRAINT "bench_runs_verdict_check" CHECK (
        "verdict" IS NULL OR "verdict" IN ('green', 'red', 'skipped', 'error')
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "bench_runs_idempotency_key_key" ON "run_insights"."bench_runs"("idempotency_key");

-- CreateIndex
CREATE INDEX "bench_runs_stack_status_idx" ON "run_insights"."bench_runs"("stack", "status");

-- CreateIndex
CREATE INDEX "bench_runs_created_at_idx" ON "run_insights"."bench_runs"("created_at");
