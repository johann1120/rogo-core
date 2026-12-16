-- An agent's fallback chain (_plans/llm-provider-design/design.md, D7, R41; implementation plan
-- Phase 4b): the model entries a run fails over to, in order. Adds only; empty for every agent.
ALTER TABLE "agents" ADD COLUMN "fallback_entry_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];
