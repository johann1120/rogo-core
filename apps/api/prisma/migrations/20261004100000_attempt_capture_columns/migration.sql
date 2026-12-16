-- What a run record keeps of an attempt (_plans/cr-retro/run-analysis-service.md, phase 2):
-- the time split, the caps, the trigger, the documents delivered, the Rogo build and task queue,
-- and the moment every row of the attempt was written; on a session, the harness's own session
-- id, its transcript files and the build. NULL on every row from before.

-- AlterTable
ALTER TABLE "activity_records" ADD COLUMN "timing" JSONB,
ADD COLUMN "caps" JSONB,
ADD COLUMN "trigger" JSONB,
ADD COLUMN "documents_delivered" JSONB,
ADD COLUMN "deploy_sha" VARCHAR(64),
ADD COLUMN "task_queue" VARCHAR(100),
ADD COLUMN "capture_ready_at" TIMESTAMPTZ;

-- AlterTable
ALTER TABLE "agent_sessions" ADD COLUMN "deploy_sha" VARCHAR(64),
ADD COLUMN "provider_session_id" VARCHAR(255),
ADD COLUMN "transcript_files" JSONB;

-- CreateIndex
CREATE INDEX "activity_records_capture_ready_at_idx" ON "activity_records"("capture_ready_at");
