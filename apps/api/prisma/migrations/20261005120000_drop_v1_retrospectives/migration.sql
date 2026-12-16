-- Retire v1 retrospectives (_plans/cr-retro/run-retrospective-service.md, 9.2): schema
-- `retrospectives` (Analyze's requests and the analyst's posted results) goes with its code. Its
-- rows are not migrated: run retrospectives (schema `run_retrospectives`) replace them, and the
-- analyst that posted them is stopped (9.1).

-- DropSchema
DROP SCHEMA IF EXISTS "retrospectives" CASCADE;
