CREATE TABLE platform.site_settings (
  person_id UUID NOT NULL REFERENCES organization.people(id) ON DELETE CASCADE ON UPDATE CASCADE,
  scope VARCHAR(80) NOT NULL,
  key VARCHAR(80) NOT NULL,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (person_id, scope, key)
);
