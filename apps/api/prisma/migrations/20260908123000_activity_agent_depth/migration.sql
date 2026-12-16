-- harness-session-modes Phase 6 (D5) — an assignment row may be keyed on the
-- design depth the triage decided: `minimal`, `full`, or NULL for every depth.
-- The one step whose MODE depends on that verdict is the architect: a full
-- design is worked by a person in their own editor, a minimal one runs
-- headless. Depth is part of the row's identity, so the unique key widens; a
-- depth-`full` row sits beside the every-depth row for the same activity and
-- scope. Existing rows keep NULL = every depth, which is what they meant.
ALTER TABLE "activity_agents" ADD COLUMN "depth" VARCHAR(20);

DROP INDEX "activity_agents_activity_type_scope_level_scope_id_key";
CREATE UNIQUE INDEX "activity_agents_activity_type_scope_level_scope_id_depth_key"
  ON "activity_agents"("activity_type", "scope_level", "scope_id", "depth");
