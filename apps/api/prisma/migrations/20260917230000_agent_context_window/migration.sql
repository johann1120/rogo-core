-- The window the serving endpoint actually runs, in tokens — what the harness
-- compacts against. NULL when the harness sizes its own context (Claude Code)
-- or the agent runs no model.
ALTER TABLE "agents" ADD COLUMN     "context_window" INTEGER;
