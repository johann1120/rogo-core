-- _plans/one-cr-store.md, Phase 6.6: the evidence moves into the CR store's document. Every
-- `cr_evidence` row becomes an entry of its change request's `cr.doc.evidence` — its id, kind,
-- key, generation and digest, oldest first, times as ISO strings (the shape `crViewEvidenceSchema`
-- reads) — and its content a blob (`shared.blobs`, scope `change-requests`, kind `evidence`),
-- referenced by its change request as large evidence always was. The table itself is dropped by
-- 20261110303000_drop_cr_inputs_evidence_preview_leases.
--
-- Content kept inline in the row becomes a `json` blob under the row's digest (`content_hash`, the
-- sha256 of its canonical JSON). A row from before evidence was digested has none, and its
-- canonical JSON cannot be written here: its blob is keyed by the sha256 of its stored text, and
-- its entry says `checked: false` — read as stored, never checked, as the row was read. An inline
-- blob's `bytes` is the length of its stored text (its canonical length is not known here).

INSERT INTO "shared"."blobs" ("scope", "digest", "kind", "encoding", "body_json", "bytes", "created_at")
SELECT 'change-requests',
       COALESCE(e."content_hash", encode(sha256(convert_to(e."payload"::text, 'UTF8')), 'hex')),
       'evidence',
       'json',
       e."payload",
       octet_length(convert_to(e."payload"::text, 'UTF8')),
       e."created_at"
  FROM "change_requests"."cr_evidence" e
 WHERE e."payload" IS NOT NULL
ON CONFLICT ("scope", "digest") DO NOTHING;

INSERT INTO "shared"."blob_refs" ("scope", "owner_kind", "owner_id", "role", "digest")
SELECT 'change-requests',
       'change_request',
       e."change_request_id"::text,
       'evidence',
       COALESCE(e."content_hash", encode(sha256(convert_to(e."payload"::text, 'UTF8')), 'hex'))
  FROM "change_requests"."cr_evidence" e
ON CONFLICT DO NOTHING;

UPDATE "change_requests"."cr" d
   SET "doc" = jsonb_set(d."doc", '{evidence}', v."evidence", true)
  FROM (
    SELECT e."change_request_id",
           jsonb_agg(
             jsonb_build_object(
               'id', e."id",
               'generation', e."generation",
               'key', e."key",
               'kind', e."kind",
               'digest', COALESCE(e."content_hash",
                                  encode(sha256(convert_to(e."payload"::text, 'UTF8')), 'hex')),
               'checked', e."content_hash" IS NOT NULL,
               'createdAt', to_char(e."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
             )
             ORDER BY e."created_at", e."id"
           ) AS "evidence"
      FROM "change_requests"."cr_evidence" e
     GROUP BY e."change_request_id"
  ) v
 WHERE d."cr_id" = v."change_request_id";
