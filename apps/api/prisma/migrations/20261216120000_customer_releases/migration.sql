CREATE TABLE change_requests.customer_releases (
  id UUID PRIMARY KEY,
  repository_id UUID NOT NULL REFERENCES organization.repositories(id) ON DELETE CASCADE ON UPDATE CASCADE,
  commit VARCHAR(64) NOT NULL,
  source VARCHAR(40) NOT NULL,
  by VARCHAR(255) NOT NULL,
  at TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX customer_releases_repository_id_commit_key
  ON change_requests.customer_releases (repository_id, commit);

CREATE INDEX customer_releases_repository_id_at_idx
  ON change_requests.customer_releases (repository_id, at);
