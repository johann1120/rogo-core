-- A persisted current-identity fence, not a second copy of repository-authored map content.
CREATE TABLE governance.code_map_revisions (
  repository_id uuid PRIMARY KEY REFERENCES organization.repositories(id) ON DELETE CASCADE,
  version varchar(64) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
