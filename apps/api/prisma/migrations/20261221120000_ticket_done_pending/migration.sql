ALTER TABLE product.ticket_triage ADD COLUMN done_pending BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX ticket_triage_connection_id_done_pending_idx ON product.ticket_triage(connection_id, done_pending);
