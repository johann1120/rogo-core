-- A typed failure classification on the failed activity record
-- (_plans/change-request-agent-interface.md, 3.2).
--
-- `{kind, source, detail}` (`FailureClass`, `change-requests/core/domain/failure-class.ts`),
-- written by the activity executor where the failure is known. The agent interface's policy reads
-- it: `retry_step` acts alone only on `kind = 'infrastructure'`. Nullable and never backfilled: a
-- record failed before this column has no class, and an unclassified failure needs approval.
ALTER TABLE "public"."activity_records" ADD COLUMN "failure_class" JSONB;
