ALTER TABLE work_tracking.items ADD COLUMN completed_at TIMESTAMPTZ;

UPDATE work_tracking.items SET completed_at = updated_at WHERE status IN ('done', 'canceled');

CREATE INDEX items_customer_id_completed_at_id_idx ON work_tracking.items(customer_id, completed_at DESC, id DESC);

CREATE OR REPLACE FUNCTION work_tracking.items_set_completed_at() RETURNS trigger AS $$
BEGIN
  IF NEW.status IN ('done', 'canceled') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.completed_at := COALESCE(NEW.completed_at, NEW.updated_at, CURRENT_TIMESTAMP);
    ELSIF OLD.status NOT IN ('done', 'canceled') OR OLD.completed_at IS NULL THEN
      NEW.completed_at := NEW.updated_at;
    ELSE
      NEW.completed_at := OLD.completed_at;
    END IF;
  ELSE
    NEW.completed_at := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER items_completed_at
  BEFORE INSERT OR UPDATE ON work_tracking.items
  FOR EACH ROW
  EXECUTE FUNCTION work_tracking.items_set_completed_at();

CREATE TABLE work_tracking.item_notes (
  id UUID PRIMARY KEY,
  work_item_id UUID NOT NULL REFERENCES work_tracking.items(id) ON DELETE CASCADE ON UPDATE CASCADE,
  customer_id UUID NOT NULL,
  body TEXT NOT NULL CHECK (btrim(body) <> ''),
  created_by VARCHAR(255) NOT NULL,
  op_id VARCHAR(200) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX item_notes_work_item_id_op_id_key ON work_tracking.item_notes(work_item_id, op_id);
CREATE INDEX item_notes_work_item_id_created_at_idx ON work_tracking.item_notes(work_item_id, created_at, id);

ALTER TABLE product.ideas ADD COLUMN created_by VARCHAR(255);
