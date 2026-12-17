INSERT INTO platform.setting_overrides (id, key, scope_level, scope_id, value, changed_by)
SELECT gen_random_uuid(), 'product-subjects.areaSyncDepth', 'customer', customer_id, '0'::jsonb, 'system:site-areas'
FROM (SELECT DISTINCT customer_id FROM organization.sites WHERE removed_at IS NULL) AS active
ON CONFLICT (key, scope_level, scope_id)
DO UPDATE SET value = EXCLUDED.value, changed_by = EXCLUDED.changed_by, changed_at = now();

DELETE FROM product.area_mappings
WHERE customer_id IN (SELECT customer_id FROM organization.sites WHERE removed_at IS NULL);
