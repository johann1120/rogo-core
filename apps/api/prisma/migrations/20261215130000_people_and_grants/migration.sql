CREATE TABLE organization.people (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL CHECK (btrim(name) <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE organization.person_identities (
  provider TEXT NOT NULL CHECK (btrim(provider) <> ''),
  subject TEXT NOT NULL CHECK (btrim(subject) <> ''),
  person_id UUID NOT NULL REFERENCES organization.people(id) ON DELETE CASCADE ON UPDATE CASCADE,
  PRIMARY KEY (provider, subject)
);

CREATE INDEX person_identities_person_id_idx ON organization.person_identities(person_id);

CREATE TABLE organization.person_grants (
  id UUID PRIMARY KEY,
  person_id UUID NOT NULL REFERENCES organization.people(id) ON DELETE CASCADE ON UPDATE CASCADE,
  role TEXT NOT NULL,
  client_id UUID REFERENCES organization.clients(id) ON DELETE CASCADE ON UPDATE CASCADE,
  customer_id UUID REFERENCES organization.customers(id) ON DELETE CASCADE ON UPDATE CASCADE,
  product_id UUID REFERENCES organization.products(id) ON DELETE CASCADE ON UPDATE CASCADE,
  project_id UUID REFERENCES organization.projects(id) ON DELETE CASCADE ON UPDATE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TIMESTAMPTZ,
  CONSTRAINT person_grants_valid_scope CHECK (
    (role = 'super_admin' AND num_nonnulls(client_id, customer_id, product_id, project_id) = 0)
    OR
    (role IN ('viewer', 'requester', 'product_owner', 'engineer')
     AND num_nonnulls(client_id, customer_id, product_id, project_id) = 1)
  )
);

CREATE INDEX person_grants_person_id_idx ON organization.person_grants(person_id);
CREATE UNIQUE INDEX person_grants_one_active ON organization.person_grants
  (person_id, role, client_id, customer_id, product_id, project_id)
  NULLS NOT DISTINCT WHERE revoked_at IS NULL;
