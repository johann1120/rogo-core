-- activity-cards-rework Phase 3 — what a card shows today, it shows after
-- close. The worktree is deleted when a CR closes and the bare clone does not
-- keep the CR branch, so every diff, file and document a closed CR's cards
-- show is captured at the moment it exists and served from these two tables.

-- What a phase changed: the exact `parent_sha..sha` range of its commit, the
-- file rows (with the pipeline-record flag) and the code files' diffs.
CREATE TABLE "phase_changes" (
    "phase_id" UUID NOT NULL,
    "parent_sha" VARCHAR(40) NOT NULL,
    "sha" VARCHAR(40) NOT NULL,
    "files" JSONB NOT NULL,
    "diff" TEXT NOT NULL,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "phase_changes_pkey" PRIMARY KEY ("phase_id")
);

ALTER TABLE "phase_changes"
  ADD CONSTRAINT "phase_changes_phase_id_fkey"
  FOREIGN KEY ("phase_id") REFERENCES "implementation_phases"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- The latest content of every document a step produced, by path.
CREATE TABLE "produced_documents" (
    "change_request_id" UUID NOT NULL,
    "path" VARCHAR(500) NOT NULL,
    "activity_record_id" UUID NOT NULL,
    "content" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "produced_documents_pkey" PRIMARY KEY ("change_request_id", "path")
);

ALTER TABLE "produced_documents"
  ADD CONSTRAINT "produced_documents_change_request_id_fkey"
  FOREIGN KEY ("change_request_id") REFERENCES "change_requests"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
