-- CR rows can be deleted by a repository/customer cascade as well as by the CR service.
-- Owner cleanup is explicit here; shared refs have no foreign key/cascade from an owner.
CREATE FUNCTION change_requests.remove_cr_blob_content() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE content_digest text;
BEGIN
  FOR content_digest IN
    SELECT DISTINCT digest FROM shared.blob_refs
    WHERE scope = 'change-requests' AND owner_kind = 'change_request' AND owner_id = OLD.id::text
    ORDER BY digest
  LOOP
    -- Serialize with FK reference creation before checking whether the bytes are still owned.
    PERFORM 1 FROM shared.blobs
      WHERE scope = 'change-requests' AND digest = content_digest FOR UPDATE;
    DELETE FROM shared.blob_refs
      WHERE scope = 'change-requests' AND owner_kind = 'change_request'
        AND owner_id = OLD.id::text AND digest = content_digest;
    DELETE FROM shared.blobs b WHERE b.scope = 'change-requests' AND b.digest = content_digest
      AND NOT EXISTS (SELECT 1 FROM shared.blob_refs r WHERE r.scope = b.scope AND r.digest = b.digest);
  END LOOP;
  RETURN OLD;
END;
$$;
CREATE TRIGGER remove_cr_blob_content AFTER DELETE ON change_requests.change_requests
FOR EACH ROW EXECUTE FUNCTION change_requests.remove_cr_blob_content();
