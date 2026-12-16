-- The CR store's document blobs (`ICrDocuments.put`, one-cr-store) were referenced with owner kind
-- `cr`, which the change request's deletion trigger (`change_requests.remove_cr_blob_content`,
-- 20261024113000_cr_blob_owner_deletion) never removes: a deleted change request left them behind.
-- They are owned as `change_request`, as evidence and transcripts own theirs. A ref already held
-- under `change_request` for the same role and digest keeps its row; the `cr` one is dropped.
INSERT INTO shared.blob_refs (scope, owner_kind, owner_id, role, digest)
SELECT scope, 'change_request', owner_id, role, digest
  FROM shared.blob_refs
 WHERE scope = 'change-requests' AND owner_kind = 'cr'
ON CONFLICT DO NOTHING;

DELETE FROM shared.blob_refs WHERE scope = 'change-requests' AND owner_kind = 'cr';
