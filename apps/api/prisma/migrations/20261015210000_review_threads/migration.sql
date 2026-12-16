-- Review threads (design-review-convergence 8.1).
--
-- One row per concern raised at a gate step of a change request: a reviewer's finding, the
-- doer's replies and the reviewer's closes, under the id `T<n>` the system assigned — unique per
-- change request and gate step. The rows are a copy of a deterministic fold over the gate's
-- stored outputs (`core/review-protocol/fold.ts`), replaced for the step after every accepted
-- submit; nothing judges from them. Deleting the CR deletes its threads. No backfill: a gate run
-- before this has no thread ids to carry, and the next accepted submit of a running gate folds
-- its history in.

-- CreateTable
CREATE TABLE "review_threads" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "step_id" VARCHAR(200) NOT NULL,
    "thread_id" VARCHAR(20) NOT NULL,
    "obligation_id" VARCHAR(90),
    "anchor" VARCHAR(300),
    "opened_by" JSONB NOT NULL,
    "reviewers" JSONB NOT NULL,
    "opened_cycle" INTEGER NOT NULL,
    "state" VARCHAR(12) NOT NULL,
    "disagree_rounds" INTEGER NOT NULL DEFAULT 0,
    "blocking" BOOLEAN NOT NULL DEFAULT false,
    "out_of_scope" BOOLEAN NOT NULL DEFAULT false,
    "escalated_cycle" INTEGER,
    "messages" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "review_threads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "review_threads_change_request_id_step_id_thread_id_key" ON "review_threads"("change_request_id", "step_id", "thread_id");

-- CreateIndex
CREATE INDEX "review_threads_state_idx" ON "review_threads"("state");

-- AddForeignKey
ALTER TABLE "review_threads" ADD CONSTRAINT "review_threads_change_request_id_fkey" FOREIGN KEY ("change_request_id") REFERENCES "change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
