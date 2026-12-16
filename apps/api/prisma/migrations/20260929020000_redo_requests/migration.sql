-- Redo a finished step (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a).
--
-- `activity_records.head_at_start`: the worktree's HEAD as the executor started the activity,
-- before anything ran. A redo returns the branch to the first one of the step's latest run.
-- Nullable: records from before this migration have none, and a redo of one runs on top of what
-- it replaces, as before.
-- `redo_requests`: one row per redo a person asked for, numbered 1, 2… per change request,
-- written before the `redoFromStep` signal and stamped part by part by the workflow's
-- `prepareRedo` activity.

-- AlterTable
ALTER TABLE "activity_records" ADD COLUMN     "head_at_start" VARCHAR(64);

-- CreateTable
CREATE TABLE "redo_requests" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "step_index" INTEGER NOT NULL,
    "phase_id" UUID,
    "step_key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "instructions" VARCHAR(8000),
    "update_base" BOOLEAN NOT NULL DEFAULT false,
    "replaces" JSONB NOT NULL,
    "requested_by" TEXT NOT NULL,
    "requested_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "head_before" TEXT,
    "reset_to" TEXT,
    "base_after" TEXT,
    "conflict" JSONB,
    "phases_superseded_at" TIMESTAMPTZ,
    "applied_at" TIMESTAMPTZ,
    "outcome" VARCHAR(20),
    "reason" VARCHAR(600),

    CONSTRAINT "redo_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "redo_requests_change_request_id_number_key" ON "redo_requests"("change_request_id", "number");

-- AddForeignKey
ALTER TABLE "redo_requests" ADD CONSTRAINT "redo_requests_change_request_id_fkey" FOREIGN KEY ("change_request_id") REFERENCES "change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

