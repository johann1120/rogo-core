-- The impact judgement names the two design steps (_plans/mvp-rework/10-cr-orchestration.md, step 2;
-- 07 split the design into the high-level and the detailed design). An old `design` meant the
-- whole design, so it reads as its earliest step, the high-level design.
ALTER TABLE "dispatch"."judgements" DROP CONSTRAINT "judgements_redo_known";

UPDATE "dispatch"."judgements" SET "redo" = 'high_level_design' WHERE "redo" = 'design';

ALTER TABLE "dispatch"."judgements" ADD CONSTRAINT "judgements_redo_known"
  CHECK (redo IS NULL OR redo IN ('brief', 'high_level_design', 'detailed_design', 'plan', 'implementation'));
