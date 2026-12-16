-- A merge conflict with a change request's target branch (_plans/merge-conflict-with-main.md,
-- Phase 1): the final review's and the closer's merge check, and a redo whose update from the
-- target branch conflicted, store what they found before the step is refused.
--
-- `base_conflicts`: one row per check that found one — the CR, the refused records, the source
-- (`check` / `redo`) and its redo request, the checking activity, the target branch and sha (left),
-- the CR's head (right, `ours_sha`), the target's commits not in the CR (newest 50) and their
-- total, the files, its status (`open` / `superseded` / `resolved`), Claude's proposal state and
-- lease, who resolved it and the merge commit. `base_conflict_items`: each conflict — a text
-- region or a whole file — with its sides, context, Claude's proposal and a person's decision.

-- CreateTable
CREATE TABLE "base_conflicts" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "record_ids" TEXT[],
    "source" VARCHAR(10) NOT NULL,
    "redo_request_id" UUID,
    "activity_type" VARCHAR(100) NOT NULL,
    "target_branch" TEXT NOT NULL,
    "target_sha" VARCHAR(64) NOT NULL,
    "ours_sha" VARCHAR(64) NOT NULL,
    "commits" JSONB NOT NULL,
    "commits_total" INTEGER NOT NULL,
    "files" TEXT[],
    "status" VARCHAR(12) NOT NULL DEFAULT 'open',
    "proposal_state" VARCHAR(10) NOT NULL DEFAULT 'queued',
    "proposal_error" VARCHAR(2000),
    "lease_holder" TEXT,
    "lease_expires_at" TIMESTAMPTZ,
    "proposed_by" TEXT,
    "resolved_by" TEXT,
    "resolved_at" TIMESTAMPTZ,
    "merge_sha" VARCHAR(64),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "base_conflicts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "base_conflict_items" (
    "id" UUID NOT NULL,
    "base_conflict_id" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "kind" VARCHAR(4) NOT NULL,
    "why" VARCHAR(20),
    "left_path" TEXT,
    "right_path" TEXT,
    "left_text" TEXT,
    "right_text" TEXT,
    "base_text" TEXT,
    "context_before" TEXT NOT NULL DEFAULT '',
    "context_after" TEXT NOT NULL DEFAULT '',
    "start_line" INTEGER,
    "proposal_choice" VARCHAR(6),
    "proposal_text" TEXT,
    "proposal_why" JSONB,
    "decision" VARCHAR(8),
    "decision_text" TEXT,
    "decided_by" TEXT,
    "decided_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "base_conflict_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "base_conflicts_change_request_id_status_idx" ON "base_conflicts"("change_request_id", "status");

-- CreateIndex
CREATE INDEX "base_conflicts_status_proposal_state_idx" ON "base_conflicts"("status", "proposal_state");

-- CreateIndex
CREATE UNIQUE INDEX "base_conflict_items_base_conflict_id_ordinal_key" ON "base_conflict_items"("base_conflict_id", "ordinal");

-- AddForeignKey
ALTER TABLE "base_conflicts" ADD CONSTRAINT "base_conflicts_change_request_id_fkey" FOREIGN KEY ("change_request_id") REFERENCES "change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "base_conflicts" ADD CONSTRAINT "base_conflicts_redo_request_id_fkey" FOREIGN KEY ("redo_request_id") REFERENCES "redo_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "base_conflict_items" ADD CONSTRAINT "base_conflict_items_base_conflict_id_fkey" FOREIGN KEY ("base_conflict_id") REFERENCES "base_conflicts"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- At most one OPEN merge conflict per change request. SQL only: Prisma cannot express a partial
-- index (`schema.prisma` says so beside the model) — keep it when the schema is re-baselined.
CREATE UNIQUE INDEX "base_conflicts_one_open_per_cr" ON "base_conflicts"("change_request_id") WHERE "status" = 'open';
