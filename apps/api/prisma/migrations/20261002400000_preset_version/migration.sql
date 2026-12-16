-- llm-provider-design Phase 3.3: the preset version each run started under.
-- OpenRouter always serves a preset's designated version and cannot pin one
-- (D8 findings), so the run records which it was. Add-only (D16).
ALTER TABLE "agent_sessions" ADD COLUMN "preset_version" VARCHAR(100);
ALTER TABLE "model_requests" ADD COLUMN "preset_version" VARCHAR(100);
