-- A failure keeps its cause, and a session says how its run ended
-- (_plans/cr-diagnosis-finds-the-cause.md 1.4, 2.1).
--
-- `activity_records.error_detail`: the thrown error's cause chain, `[{ name, message, code? }]`,
-- innermost last, each message bounded and secret-scrubbed. `error_message` keeps the outer
-- message the workflow saw; this keeps what it wrapped.
--
-- `agent_sessions.stop_reason` / `num_turns`: the harness run's own end (`end_turn`, …) and its
-- turn count. Nothing stored either before; `model_requests.stop_reason` is per request.
-- Rows from before stay NULL.

ALTER TABLE "change_requests"."activity_records" ADD COLUMN "error_detail" JSONB;

ALTER TABLE "agent_execution"."agent_sessions" ADD COLUMN "stop_reason" VARCHAR(64);
ALTER TABLE "agent_execution"."agent_sessions" ADD COLUMN "num_turns" INTEGER;
