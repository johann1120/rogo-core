-- Distinct accepted edits can return to earlier bytes without being mistaken for an old retry.
-- NULL retains the original content/owner identity used by backfills and legacy callers.
ALTER TABLE change_requests.produced_document_revisions
ADD COLUMN write_intent_id text;
