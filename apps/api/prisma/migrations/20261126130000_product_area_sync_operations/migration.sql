CREATE TABLE product.area_sync_operations (
  customer_id UUID NOT NULL,
  op_id TEXT NOT NULL,
  product_id UUID NOT NULL,
  command JSONB NOT NULL,
  digest VARCHAR(64) NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'pending',
  area_id UUID,
  basis JSONB,
  answer JSONB,
  error TEXT,
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (customer_id, op_id),
  CONSTRAINT area_sync_status CHECK (status IN ('pending', 'failed', 'complete', 'conflict'))
);
CREATE INDEX area_sync_scope_status ON product.area_sync_operations(customer_id, product_id, status);
