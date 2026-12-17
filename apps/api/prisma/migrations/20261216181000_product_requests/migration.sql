ALTER TABLE product.work_items ADD COLUMN request_id uuid, ADD COLUMN request_title text, ADD COLUMN request_text text;
UPDATE product.work_items SET request_id = work_item_id;
ALTER TABLE product.work_items ALTER COLUMN request_id SET NOT NULL;
CREATE UNIQUE INDEX work_items_customer_id_product_id_request_id_project_id_key
ON product.work_items(customer_id, product_id, request_id, project_id);
