-- The harness a session ran on (_plans/subscription-fallback/design.md, D9): a chained run's link
-- can be on another harness than its agent. Null on every session recorded before.

-- AlterTable
ALTER TABLE "agent_sessions" ADD COLUMN "harness" VARCHAR(50);
