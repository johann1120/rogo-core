-- A Bug can say how it might be fixed (_plans/work-item-kind-fields.md 2.1): `proposed_fix`, free
-- text like its steps and evidence, empty on every Bug filed before it.
ALTER TABLE "work_tracking"."bugs" ADD COLUMN "proposed_fix" TEXT;
