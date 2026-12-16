-- The change request's functional area list (_plans/mvp-rework/15-functional-domain-gates.md,
-- "Data"): one row per revision, the whole list in each row, in the change-requests domain's
-- schema (13's map). `change_requests.metadata.areas` stays, written only as the current
-- revision's projection in the same transaction. No backfill: a CR with no rows is from before 15
-- and keeps today's flow. The schema and the table are created IF NOT EXISTS, as 05's
-- `person_asks`; the change request table is in `change_requests` since 13
-- (`20261019235000_schemas_by_domain`), so the foreign key names it there.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "change_requests";

-- CreateTable
CREATE TABLE IF NOT EXISTS "change_requests"."functional_area_list_revisions" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "revised_by" VARCHAR(30) NOT NULL,
    "actor" VARCHAR(255),
    "activity_record_id" UUID,
    "entries" JSONB NOT NULL,
    "dropped" JSONB NOT NULL DEFAULT '[]',
    "changes" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "functional_area_list_revisions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "functional_area_list_revisions_revised_by_check" CHECK (
      "revised_by" IN ('cr_intake', 'solution_architect', 'detailed_design', 'developer', 'person')
    ),
    CONSTRAINT "functional_area_list_revisions_revision_check" CHECK ("revision" >= 1)
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "functional_area_list_revisions_change_request_id_revision_key"
  ON "change_requests"."functional_area_list_revisions"("change_request_id", "revision");

-- AddForeignKey
ALTER TABLE "change_requests"."functional_area_list_revisions"
  DROP CONSTRAINT IF EXISTS "functional_area_list_revisions_change_request_id_fkey";
ALTER TABLE "change_requests"."functional_area_list_revisions"
  ADD CONSTRAINT "functional_area_list_revisions_change_request_id_fkey"
  FOREIGN KEY ("change_request_id") REFERENCES "change_requests"."change_requests"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
