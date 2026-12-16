-- Retain legacy conversion identities for the offline preservation/cutover.
ALTER TABLE product.ideas ADD COLUMN converted_to_area_id UUID;
