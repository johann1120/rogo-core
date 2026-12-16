CREATE TABLE work_tracking.work_item_create_receipts (
  customer_id uuid NOT NULL,
  op_id text NOT NULL,
  work_item_id uuid NOT NULL,
  payload_digest varchar(64) NOT NULL,
  answer jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (customer_id, op_id)
);
