BEGIN;
ALTER TABLE product.ticket_board_connections
  ADD COLUMN new_work_group_id TEXT,
  ADD COLUMN severity_labels TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE product.ticket_work_links
  ALTER COLUMN parent_item_id DROP NOT NULL,
  ADD COLUMN group_id TEXT,
  ADD CONSTRAINT ticket_work_links_destination CHECK ((parent_item_id IS NULL) <> (group_id IS NULL));
COMMIT;
