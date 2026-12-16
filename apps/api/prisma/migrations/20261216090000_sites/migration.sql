CREATE TABLE organization.sites (
  id UUID PRIMARY KEY,
  customer_id UUID NOT NULL REFERENCES organization.customers(id) ON DELETE CASCADE ON UPDATE CASCADE,
  name TEXT NOT NULL CHECK (btrim(name) <> ''),
  link TEXT NOT NULL CHECK (btrim(link) <> ''),
  access_team TEXT NOT NULL CHECK (btrim(access_team) <> ''),
  access_audience TEXT NOT NULL CHECK (btrim(access_audience) <> ''),
  certificate TEXT NOT NULL CHECK (certificate ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  removed_at TIMESTAMPTZ
);

CREATE INDEX sites_customer_id_idx ON organization.sites(customer_id);
CREATE UNIQUE INDEX sites_one_per_customer ON organization.sites(customer_id) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX sites_one_per_certificate ON organization.sites(certificate) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX sites_one_per_audience ON organization.sites(access_audience) WHERE removed_at IS NULL;
