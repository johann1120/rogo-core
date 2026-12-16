-- _plans/one-cr-store.md, Phase 7.3: a run's harness transcript files go through the CR store. When
-- a run ends, every file of every path the harness reported (`agent_sessions.transcript_files`) is
-- copied: one row here per file, the bytes on `shared.blobs` (scope `change-requests`) referenced
-- by the change request, so deleting it frees them. A sweep copies an ended attempt the worker died
-- before copying. Nothing is backfilled: an attempt from before is copied the first time Rogo reads
-- it (the run record), from the harness files where they are still kept.

CREATE TABLE "change_requests"."cr_transcripts" (
    "id" UUID NOT NULL,
    "cr_id" UUID NOT NULL,
    "activity_record_id" UUID NOT NULL,
    "agent_session_id" UUID NOT NULL,
    "harness" VARCHAR(50),
    "kind" VARCHAR(20) NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "source_path" TEXT NOT NULL,
    "relative_path" TEXT NOT NULL,
    "path_index" INTEGER NOT NULL,
    "bytes" INTEGER NOT NULL,
    "digest" VARCHAR(64),
    "copied_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cr_transcripts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cr_transcripts_kind_check" CHECK ("kind" IN ('transcript', 'usage')),
    CONSTRAINT "cr_transcripts_state_check" CHECK (
        ("state" = 'copied' AND "digest" IS NOT NULL)
        OR ("state" IN ('missing', 'too_large') AND "digest" IS NULL))
);

CREATE UNIQUE INDEX "cr_transcripts_agent_session_id_source_path_relative_path_key"
    ON "change_requests"."cr_transcripts"("agent_session_id", "source_path", "relative_path");
CREATE INDEX "cr_transcripts_cr_id_activity_record_id_idx"
    ON "change_requests"."cr_transcripts"("cr_id", "activity_record_id");
CREATE INDEX "cr_transcripts_activity_record_id_idx"
    ON "change_requests"."cr_transcripts"("activity_record_id");

ALTER TABLE "change_requests"."cr_transcripts" ADD CONSTRAINT "cr_transcripts_cr_id_fkey"
    FOREIGN KEY ("cr_id") REFERENCES "change_requests"."cr"("cr_id") ON DELETE CASCADE ON UPDATE CASCADE;
