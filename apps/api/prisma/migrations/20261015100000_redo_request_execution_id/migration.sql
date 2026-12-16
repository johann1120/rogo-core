-- A redo request's execution id (_plans/change-request-agent-interface.md, 2.7).
--
-- An act of the agent interface runs under a durable execution id, so a repeat (an approval's
-- execution recovered after a crash, a retried call) can find what the first run did instead of
-- doing it again. A redo's effect is its request row and the signal sent after it: the row now
-- carries the execution id, and a repeat that finds it returns that request and sends nothing.
-- Null for every redo a person asks for from the page; unique where set — Postgres lets NULLs
-- repeat under a unique index.

-- AlterTable
ALTER TABLE "redo_requests" ADD COLUMN "execution_id" VARCHAR(64);

-- CreateIndex
CREATE UNIQUE INDEX "redo_requests_execution_id_key" ON "redo_requests"("execution_id");
