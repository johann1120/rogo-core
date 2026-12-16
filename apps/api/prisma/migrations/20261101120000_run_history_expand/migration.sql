-- Run history, expand (_plans/activity-data-model.md, Phase 1: 1.1 and 1.2): run · step · round
-- as stored facts. A change request's runs (`cr_runs`, one per start-over), the workflow steps each
-- run reached (`run_steps`, nested through `parent_round_id`), and the rounds of work of each step
-- (`step_rounds`); `activity_records` gains its run, its innermost round, its seat and the legacy
-- `review_threads` the backfill moves onto it; `implementation_phases` its run; `change_requests`
-- its current run. Additive only: every new column is nullable and nothing writes them yet, so a
-- rollback to the code before still reads every row and today's executor still inserts (a record
-- with no run and no round passes every foreign key: MATCH SIMPLE skips a key with a NULL in it).
--
-- Written by hand on top of Prisma's DDL — keep them when the schema is ever re-baselined:
-- - the first NOT VALID constraints in this repository: the four foreign keys from existing
--   tables (activity_records ×2, implementation_phases, change_requests) to the new ones. NOT
--   VALID skips the scan of today's rows (all NULL in the new columns anyway) and still checks
--   every row inserted or updated from now on. The contract migration (Phase 7.1) validates them.
--   Prisma's diff does not compare validation. The foreign keys among the three new, empty tables
--   are plain;
-- - the unique index on run_steps (run_id, parent_round_id, step_key) is NULLS NOT DISTINCT
--   (Postgres 15+), so two top-level steps (parent NULL) with one key in one run collide. Prisma
--   models the index but not the NULLS clause, and its diff does not compare it;
-- - `cr_runs_one_start_per_cr`, a partial unique index at the end: one `start` run per change
--   request. Prisma cannot express a partial index.
--
-- The composite keys make a wrong placement impossible, across change requests too: a record's
-- round is in its run and its run is its own change request's (activity_records → step_rounds
-- (id, run_id), → cr_runs (id, change_request_id)); a round's run is its step's run; a child
-- step's run is its parent round's run; a phase's run is its change request's; a change request's
-- current run is one of its own. The (id, run_id) and (id, change_request_id) uniques exist only
-- as those keys' targets.
--
-- change_requests ↔ cr_runs is a cycle (cr_runs.change_request_id, change_requests.current_run_id)
-- and neither key is DEFERRABLE: a change request exists before its first run, and `openRun`
-- inserts the run before it moves `current_run_id` in the same transaction, so no statement needs
-- a check postponed. The keys from existing tables are ON DELETE NO ACTION, checked at the end of
-- the statement, so deleting a change request (which cascades to its runs, records and phases)
-- passes. Redo requests and phases a round or a run names are SET NULL: a restart keeps them, but a
-- run or round row outlives one that is ever removed first (a deletion order, a cleanup).
--
-- No intake CHECK yet (1.2): even NOT VALID checks new rows, and today's executor inserts records
-- with no round until Phase 3. It comes with the contract (7.1).

-- AlterTable
ALTER TABLE "change_requests"."change_requests" ADD COLUMN     "current_run_id" UUID;

-- AlterTable
ALTER TABLE "change_requests"."implementation_phases" ADD COLUMN     "run_id" UUID;

-- AlterTable
ALTER TABLE "change_requests"."activity_records" ADD COLUMN     "review_threads" JSONB,
ADD COLUMN     "round_id" UUID,
ADD COLUMN     "run_id" UUID,
ADD COLUMN     "seat_key" VARCHAR(300),
ADD COLUMN     "seat_kind" VARCHAR(30);

-- CreateTable
CREATE TABLE "change_requests"."cr_runs" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "reason" VARCHAR(20) NOT NULL,
    "redo_request_id" UUID,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_by" VARCHAR(255),
    "ended_at" TIMESTAMPTZ,
    "end_reason" VARCHAR(20),
    "source" VARCHAR(20) NOT NULL DEFAULT 'workflow',

    CONSTRAINT "cr_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "change_requests"."run_steps" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "parent_round_id" UUID,
    "step_key" VARCHAR(300) NOT NULL,
    "phase_number" INTEGER,
    "step_index" INTEGER NOT NULL,
    "kind" VARCHAR(20) NOT NULL,

    CONSTRAINT "run_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "change_requests"."step_rounds" (
    "id" UUID NOT NULL,
    "run_step_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "opened_by" VARCHAR(20) NOT NULL,
    "redo_request_id" UUID,
    "gate_cycle" INTEGER,
    "phase_id" UUID,
    "opened_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" VARCHAR(20) NOT NULL,

    CONSTRAINT "step_rounds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cr_runs_redo_request_id_key" ON "change_requests"."cr_runs"("redo_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "cr_runs_change_request_id_number_key" ON "change_requests"."cr_runs"("change_request_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "cr_runs_id_change_request_id_key" ON "change_requests"."cr_runs"("id", "change_request_id");

-- CreateIndex
CREATE INDEX "run_steps_parent_round_id_idx" ON "change_requests"."run_steps"("parent_round_id");

-- CreateIndex (NULLS NOT DISTINCT added by hand)
CREATE UNIQUE INDEX "run_steps_run_id_parent_round_id_step_key_key" ON "change_requests"."run_steps"("run_id", "parent_round_id", "step_key") NULLS NOT DISTINCT;

-- CreateIndex
CREATE UNIQUE INDEX "run_steps_id_run_id_key" ON "change_requests"."run_steps"("id", "run_id");

-- CreateIndex
CREATE INDEX "step_rounds_redo_request_id_idx" ON "change_requests"."step_rounds"("redo_request_id");

-- CreateIndex
CREATE INDEX "step_rounds_phase_id_idx" ON "change_requests"."step_rounds"("phase_id");

-- CreateIndex
CREATE UNIQUE INDEX "step_rounds_run_step_id_number_key" ON "change_requests"."step_rounds"("run_step_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "step_rounds_id_run_id_key" ON "change_requests"."step_rounds"("id", "run_id");

-- CreateIndex
CREATE INDEX "activity_records_run_id_round_id_idx" ON "change_requests"."activity_records"("run_id", "round_id");

-- AddForeignKey (NOT VALID added by hand)
ALTER TABLE "change_requests"."change_requests" ADD CONSTRAINT "change_requests_current_run_id_id_fkey" FOREIGN KEY ("current_run_id", "id") REFERENCES "change_requests"."cr_runs"("id", "change_request_id") ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID;

-- AddForeignKey (NOT VALID added by hand)
ALTER TABLE "change_requests"."implementation_phases" ADD CONSTRAINT "implementation_phases_run_id_change_request_id_fkey" FOREIGN KEY ("run_id", "change_request_id") REFERENCES "change_requests"."cr_runs"("id", "change_request_id") ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID;

-- AddForeignKey (NOT VALID added by hand)
ALTER TABLE "change_requests"."activity_records" ADD CONSTRAINT "activity_records_run_id_change_request_id_fkey" FOREIGN KEY ("run_id", "change_request_id") REFERENCES "change_requests"."cr_runs"("id", "change_request_id") ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID;

-- AddForeignKey (NOT VALID added by hand)
ALTER TABLE "change_requests"."activity_records" ADD CONSTRAINT "activity_records_round_id_run_id_fkey" FOREIGN KEY ("round_id", "run_id") REFERENCES "change_requests"."step_rounds"("id", "run_id") ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID;

-- AddForeignKey
ALTER TABLE "change_requests"."cr_runs" ADD CONSTRAINT "cr_runs_change_request_id_fkey" FOREIGN KEY ("change_request_id") REFERENCES "change_requests"."change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_requests"."cr_runs" ADD CONSTRAINT "cr_runs_redo_request_id_fkey" FOREIGN KEY ("redo_request_id") REFERENCES "change_requests"."redo_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_requests"."run_steps" ADD CONSTRAINT "run_steps_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "change_requests"."cr_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_requests"."run_steps" ADD CONSTRAINT "run_steps_parent_round_id_run_id_fkey" FOREIGN KEY ("parent_round_id", "run_id") REFERENCES "change_requests"."step_rounds"("id", "run_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_requests"."step_rounds" ADD CONSTRAINT "step_rounds_run_step_id_run_id_fkey" FOREIGN KEY ("run_step_id", "run_id") REFERENCES "change_requests"."run_steps"("id", "run_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_requests"."step_rounds" ADD CONSTRAINT "step_rounds_redo_request_id_fkey" FOREIGN KEY ("redo_request_id") REFERENCES "change_requests"."redo_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_requests"."step_rounds" ADD CONSTRAINT "step_rounds_phase_id_fkey" FOREIGN KEY ("phase_id") REFERENCES "change_requests"."implementation_phases"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- One `start` run per change request: a repeat of the first start finds it (written by hand).
CREATE UNIQUE INDEX "cr_runs_one_start_per_cr" ON "change_requests"."cr_runs"("change_request_id") WHERE "reason" = 'start';
