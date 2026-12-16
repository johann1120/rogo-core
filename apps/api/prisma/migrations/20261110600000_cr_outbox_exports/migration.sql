-- _plans/one-cr-store.md, Phase 9.1: the CR folder is an export of the store. Every revision of a
-- CR folder document (`produced_document_revisions`, its bytes on `shared.blobs`) puts one entry on
-- the change request's outbox in the revision's own transaction: what the exporter writes into the
-- worktree. An entry is no change of the document, so it takes no version (`version` NULL — every
-- applied change keeps its version, unique per change request) and appends no event; its
-- operation id is `export:<revision id>` (unique per change request, so a retried save enqueues it
-- once) and `activity_record_id` names the attempt that wrote it — a delivery commit takes only its
-- own attempt's entries. `exported_at` is set once the commit carrying it landed.

ALTER TABLE "change_requests"."cr_outbox" ALTER COLUMN "version" DROP NOT NULL;
ALTER TABLE "change_requests"."cr_outbox" ADD COLUMN "activity_record_id" UUID;

CREATE INDEX "cr_outbox_cr_id_activity_record_id_idx"
    ON "change_requests"."cr_outbox"("cr_id", "activity_record_id");

-- Every revision written before: on the outbox, exported — its bytes are wherever its commit put
-- them; a delivery still writes its own attempt's revisions whatever their mark.
INSERT INTO "change_requests"."cr_outbox"
    ("id", "cr_id", "version", "op_id", "change", "at", "exported_at", "activity_record_id")
SELECT gen_random_uuid(), r."change_request_id", NULL, 'export:' || r."id",
       jsonb_build_object(
         'kind', 'documentWritten',
         'path', r."path",
         'revisionId', r."id",
         'digest', r."content_hash",
         'activityRecordId', r."activity_record_id"),
       r."created_at", r."created_at", r."activity_record_id"
  FROM "change_requests"."produced_document_revisions" r
  JOIN "change_requests"."cr" c ON c."cr_id" = r."change_request_id"
ON CONFLICT DO NOTHING;
