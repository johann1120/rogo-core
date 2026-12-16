-- The base conversation's record (_plans/mvp-rework/02-base-conversation.md, A1).
--
-- Target chat's conversations table becomes the base every chat is built on and moves to the
-- agent-execution domain's schema: same table, same rows, its indexes, primary key and the
-- proposals' foreign key move with it (`SET SCHEMA`). Each row gains its `purpose` (every existing
-- row is a target chat's); the columns another purpose may not have are relaxed: an operator's
-- retro has no customer, a bot follow-up no agent, 04's headless_run row no opener or activity,
-- and a headless intake (03) no session yet. `descriptor`, `descriptor_version` and
-- `session_open` stay, target chat's own. No compatibility view: the deploy recipe refuses a
-- rollback across a migration.
--
-- `agent_execution` is created by 01's `20261018210000_session_resume_leases`; IF NOT EXISTS keeps
-- this migration correct whichever of the two a database meets first.
--
-- `interactive_tickets.start_options`: what a ticket's session was started with, so a re-open
-- (cr_step, A4) keeps a rig run's bypassPermissions and extraInstructions.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "agent_execution";

-- Move the table
ALTER TABLE "target_chat"."conversations" SET SCHEMA "agent_execution";

-- The purpose, and the relaxed columns
ALTER TABLE "agent_execution"."conversations"
  ADD COLUMN "purpose" VARCHAR(40) NOT NULL DEFAULT 'target_chat',
  ALTER COLUMN "customer_id" DROP NOT NULL,
  ALTER COLUMN "agent_id" DROP NOT NULL,
  ALTER COLUMN "opened_by" DROP NOT NULL,
  ALTER COLUMN "activity_type" DROP NOT NULL,
  ALTER COLUMN "session_key" DROP NOT NULL;

-- Every writer names its purpose from here on.
ALTER TABLE "agent_execution"."conversations" ALTER COLUMN "purpose" DROP DEFAULT;

-- CreateIndex
CREATE INDEX "conversations_purpose_state_idx" ON "agent_execution"."conversations"("purpose", "state");

-- AlterTable
ALTER TABLE "public"."interactive_tickets" ADD COLUMN "start_options" JSONB;
