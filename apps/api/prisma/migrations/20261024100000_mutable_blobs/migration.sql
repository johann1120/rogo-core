CREATE TABLE shared.blobs (
  scope varchar(100) NOT NULL,
  digest varchar(64) NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  kind varchar(100) NOT NULL,
  encoding varchar(10) NOT NULL CHECK (encoding IN ('json', 'gzip', 'identity')),
  body_json jsonb,
  body_blob bytea,
  bytes integer NOT NULL CHECK (bytes >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, digest),
  CHECK ((encoding = 'json' AND body_json IS NOT NULL AND body_blob IS NULL)
      OR (encoding IN ('gzip', 'identity') AND body_json IS NULL AND body_blob IS NOT NULL))
);
CREATE TABLE shared.blob_refs (
  scope varchar(100) NOT NULL,
  owner_kind varchar(100) NOT NULL,
  owner_id varchar(255) NOT NULL,
  role varchar(100) NOT NULL,
  digest varchar(64) NOT NULL,
  PRIMARY KEY (scope, owner_kind, owner_id, role, digest),
  FOREIGN KEY (scope, digest) REFERENCES shared.blobs(scope, digest)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX blob_refs_scope_digest_idx ON shared.blob_refs(scope, digest);
