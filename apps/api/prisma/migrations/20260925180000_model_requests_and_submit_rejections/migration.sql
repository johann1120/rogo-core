-- pipeline-efficiency #6 — record every model request, and keep every refusal.
--
-- `model_requests`: one row per request a headless run sent its model, read
-- from the harness's session record after the run. `agent_turns` is one row
-- per prompt, so it could not say where a request's time went: its first-token
-- wait, its generation, or how much of its input the cache served.
--
-- `activity_records.submit_rejections`: the draft's refusals, copied in the
-- update that replaces `output_data` with the result — which used to wipe them.
-- AlterTable
ALTER TABLE "activity_records" ADD COLUMN     "submit_rejections" JSONB;

-- CreateTable
CREATE TABLE "model_requests" (
    "id" UUID NOT NULL,
    "agent_session_id" UUID NOT NULL,
    "activity_record_id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "request_index" INTEGER NOT NULL,
    "prompt_index" INTEGER NOT NULL,
    "provider" VARCHAR(100),
    "model" VARCHAR(200),
    "answered_model" VARCHAR(200),
    "response_id" VARCHAR(200),
    "stop_reason" VARCHAR(50),
    "tokens_uncached_input" INTEGER NOT NULL DEFAULT 0,
    "tokens_cached_input" INTEGER NOT NULL DEFAULT 0,
    "tokens_output" INTEGER NOT NULL DEFAULT 0,
    "tool_calls" JSONB NOT NULL DEFAULT '[]',
    "retries" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMPTZ NOT NULL,
    "first_token_at" TIMESTAMPTZ,
    "ended_at" TIMESTAMPTZ,
    "error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "model_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "model_requests_agent_session_id_idx" ON "model_requests"("agent_session_id");

-- CreateIndex
CREATE INDEX "model_requests_activity_record_id_idx" ON "model_requests"("activity_record_id");

-- CreateIndex
CREATE INDEX "model_requests_change_request_id_idx" ON "model_requests"("change_request_id");

-- CreateIndex
CREATE INDEX "model_requests_provider_started_at_idx" ON "model_requests"("provider", "started_at");

-- AddForeignKey
ALTER TABLE "model_requests" ADD CONSTRAINT "model_requests_agent_session_id_fkey" FOREIGN KEY ("agent_session_id") REFERENCES "agent_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_requests" ADD CONSTRAINT "model_requests_activity_record_id_fkey" FOREIGN KEY ("activity_record_id") REFERENCES "activity_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

