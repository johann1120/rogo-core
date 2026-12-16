-- convert_to is generally STABLE because its target encoding can vary. This wrapper fixes UTF8,
-- matching the existing Node SHA-256 owner regardless of client_encoding. No new extension.
CREATE FUNCTION change_requests.utf8_sha256(value text) RETURNS varchar(64)
  LANGUAGE SQL IMMUTABLE STRICT PARALLEL SAFE
  AS $$ SELECT encode(sha256(convert_to(value, 'UTF8')), 'hex') $$;

-- Derived metadata of the existing original-brief owner. No second writer or duplicate CR fact.
ALTER TABLE change_requests.change_requests ADD COLUMN requirements_content_hash varchar(64)
  GENERATED ALWAYS AS (change_requests.utf8_sha256(requirements)) STORED;
