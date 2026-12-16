-- The rejection on the record anyone actually reads.
--
-- A headless step delivers by calling its submit tool. When the payload was
-- refused, `error_message` said only which ceiling the run hit, and the counts
-- and reasons lived in `agent_turns.tool_calls` behind a jsonb-array join that
-- one separate command knew how to do. These three columns put the cause where
-- `error_message` already is.
ALTER TABLE "activity_records" ADD COLUMN "submit_attempts" INTEGER;
ALTER TABLE "activity_records" ADD COLUMN "last_rejection" TEXT;
ALTER TABLE "activity_records" ADD COLUMN "session_path" TEXT;
