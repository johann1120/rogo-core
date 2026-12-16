-- five-signal-design-triage Phase 3 — an assignment row is keyed on the
-- ASSURANCE LEVEL, not on the design triage's `depth` word.
--
-- `depth` was one number answering four unrelated questions; "which agent
-- writes this design" is the one the level already answers, being the max over
-- what the change MOVES (a contract, a one-way door) and WHERE it lands.
--
-- Backfill maps the two depths onto the levels that carry the same meaning:
-- a `full` row existed to send an escalated design to a person's own editor,
-- which is level 3; a `minimal` row is the earned discount, level 1.

ALTER TABLE "activity_agents" ADD COLUMN "assurance_level" INTEGER;

UPDATE "activity_agents" SET "assurance_level" = 3 WHERE "depth" = 'full';
UPDATE "activity_agents" SET "assurance_level" = 1 WHERE "depth" = 'minimal';

-- The old key ended in `depth`; the new one ends in the level that replaced it.
DROP INDEX IF EXISTS "activity_agents_activity_type_scope_level_scope_id_depth_key";

ALTER TABLE "activity_agents" DROP COLUMN "depth";

CREATE UNIQUE INDEX "activity_agents_activity_type_scope_level_scope_id_assuranc_key"
  ON "activity_agents" ("activity_type", "scope_level", "scope_id", "assurance_level");
