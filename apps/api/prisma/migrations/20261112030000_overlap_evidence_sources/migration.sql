-- Additive: historical documents/scores remain readable. Missing semantic hashes are ineligible
-- for snapshot admission until the CR-owned backfill has read and classified their exact bytes.
ALTER TABLE change_requests.produced_document_revisions
  ADD COLUMN source_content_hash varchar(64);
UPDATE change_requests.produced_document_revisions
  SET source_content_hash = content_hash WHERE path NOT LIKE '%/requirements.md';

CREATE TABLE dispatch.overlap_snapshots (
  id varchar(64) PRIMARY KEY,
  change_request_id uuid NOT NULL REFERENCES change_requests.change_requests(id) ON DELETE CASCADE,
  repository_id uuid NOT NULL REFERENCES organization.repositories(id) ON DELETE CASCADE,
  manifest jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX overlap_snapshots_cr_idx ON dispatch.overlap_snapshots(change_request_id);
CREATE INDEX overlap_snapshots_repo_idx ON dispatch.overlap_snapshots(repository_id);
