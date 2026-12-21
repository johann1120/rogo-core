BEGIN;
LOCK TABLE product.ticket_board_connections, product.ticket_triage IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM product.ticket_board_connections) OR EXISTS (SELECT FROM product.ticket_triage) THEN
    RAISE EXCEPTION 'Existing Monday connections or triage records require conversion before ticket_board_fit';
  END IF;
END $$;
ALTER TABLE product.ticket_board_connections
  DROP COLUMN projects, DROP COLUMN type_labels,
  ADD COLUMN triage_labels JSONB,
  ADD COLUMN status_labels JSONB,
  ADD COLUMN closed_labels JSONB,
  ADD COLUMN ticket_type_labels JSONB,
  ADD COLUMN dev_type_labels JSONB,
  ADD COLUMN modules JSONB,
  ADD COLUMN catch_all_item_id TEXT,
  ADD COLUMN mirror_work_from TIMESTAMPTZ;
ALTER TABLE product.ticket_triage ADD COLUMN open_round BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX ticket_triage_connection_id_open_round_idx ON product.ticket_triage(connection_id, open_round);
ALTER TABLE product.ticket_triage
  DROP COLUMN open_work, DROP COLUMN proposal_ids, DROP COLUMN work_item_ids;
CREATE TABLE product.ticket_work_links (
  connection_id UUID NOT NULL REFERENCES product.ticket_board_connections(id) ON DELETE CASCADE ON UPDATE CASCADE,
  key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  attempted_at TIMESTAMPTZ,
  parent_item_id TEXT NOT NULL,
  module_item_id TEXT NOT NULL,
  ticket_id TEXT,
  dev_item_id TEXT,
  proposal_id TEXT,
  decision TEXT,
  work_item_id TEXT,
  mirrored_status TEXT,
  link_posted BOOLEAN NOT NULL,
  needs_operator BOOLEAN NOT NULL,
  open BOOLEAN NOT NULL,
  PRIMARY KEY (connection_id, key)
);
CREATE INDEX ticket_work_links_connection_id_created_at_idx ON product.ticket_work_links(connection_id, created_at);
CREATE INDEX ticket_work_links_connection_id_open_idx ON product.ticket_work_links(connection_id, open);
CREATE INDEX ticket_work_links_work_item_id_idx ON product.ticket_work_links(work_item_id);
CREATE INDEX ticket_work_links_proposal_id_idx ON product.ticket_work_links(proposal_id);
CREATE TABLE product.ticket_previews (
  id UUID PRIMARY KEY,
  connection_id UUID NOT NULL REFERENCES product.ticket_board_connections(id) ON DELETE CASCADE ON UPDATE CASCADE,
  ticket_id VARCHAR(40) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  digest TEXT NOT NULL,
  resumed BOOLEAN NOT NULL,
  payload JSONB NOT NULL
);
CREATE INDEX ticket_previews_created_at_idx ON product.ticket_previews(created_at);
CREATE INDEX ticket_previews_connection_id_idx ON product.ticket_previews(connection_id);
COMMIT;
