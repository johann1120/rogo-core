-- Retain the original UTF-8 digest, without requiring a database gzip extension.
ALTER TABLE change_requests.produced_documents ADD COLUMN content_hash varchar(64);
UPDATE change_requests.produced_documents
SET content_hash = encode(sha256(convert_to(content, 'UTF8')), 'hex');

-- BEGIN DOCUMENT BLOB BACKFILL
INSERT INTO shared.blobs (scope, digest, kind, encoding, body_blob, bytes, created_at)
SELECT 'change-requests', content_hash, 'document', 'identity', convert_to(content, 'UTF8'),
       octet_length(convert_to(content, 'UTF8')), created_at
FROM change_requests.produced_document_revisions
UNION ALL
SELECT 'change-requests', content_hash, 'document', 'identity', convert_to(content, 'UTF8'),
       octet_length(convert_to(content, 'UTF8')), created_at
FROM change_requests.produced_documents
ON CONFLICT (scope, digest) DO NOTHING;

INSERT INTO shared.blob_refs (scope, owner_kind, owner_id, role, digest)
SELECT 'change-requests', 'change_request', change_request_id::text, 'document', content_hash
FROM change_requests.produced_document_revisions
UNION
SELECT 'change-requests', 'change_request', change_request_id::text, 'document', content_hash
FROM change_requests.produced_documents
ON CONFLICT DO NOTHING;
-- END DOCUMENT BLOB BACKFILL

ALTER TABLE change_requests.produced_documents ALTER COLUMN content_hash SET NOT NULL;
ALTER TABLE change_requests.produced_documents DROP COLUMN content;
ALTER TABLE change_requests.produced_document_revisions DROP COLUMN content;
ALTER TABLE change_requests.cr_evidence ALTER COLUMN payload DROP NOT NULL;
ALTER TABLE change_requests.cr_evidence ADD COLUMN content_hash varchar(64);
ALTER TABLE change_requests.cr_evidence ADD CONSTRAINT cr_evidence_content_present
  CHECK (payload IS NOT NULL OR content_hash IS NOT NULL);
