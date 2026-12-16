-- The Dispatcher's switch moves into the settings registry (_plans/settings-registry/
-- settings-registry.md, 6.1): every `dispatch.settings` row becomes the customer-scope override of
-- `dispatching-the-work.acts`, `false` included, with one `event_log` history row each (entity
-- type `setting`, as `PrismaSettingOverrides` writes them, marked `movedFrom`). A row with no
-- `changed_by` is attributed to `system:dispatch-settings` (the override's column is NOT NULL).
-- `changed_at` is kept.
--
-- Idempotent: a customer that already has the override keeps it, and gets no second history row.
-- No schema change: `dispatch.settings` stays, and this release keeps writing it beside the
-- override (dual-write), because a rollback refuses across a migration boundary and a forced one
-- runs the old code against `dispatch.settings`. A later release stops the dual-write and drops it.
--
-- After a forced rollback and a roll-forward, a switch flipped during the rollback window exists
-- only in `dispatch.settings`. To bring it over, re-run the copy with
--   ON CONFLICT ("key","scope_level","scope_id") DO UPDATE
--     SET "value" = EXCLUDED."value", "changed_by" = EXCLUDED."changed_by",
--         "changed_at" = EXCLUDED."changed_at"
--     WHERE "setting_overrides"."changed_at" < EXCLUDED."changed_at"
-- in place of DO NOTHING.
--
-- The conflict target is the unique index `setting_overrides_key_scope_level_scope_id_key`
-- (NULLS NOT DISTINCT); a customer scope id is never NULL.

WITH moved AS (
  INSERT INTO "setting_overrides" ("id", "key", "scope_level", "scope_id", "value", "changed_by", "changed_at")
  SELECT gen_random_uuid(), 'dispatching-the-work.acts', 'customer', s."customer_id", to_jsonb(s."acts"),
         COALESCE(s."changed_by", 'system:dispatch-settings'), s."changed_at"
  FROM "dispatch"."settings" s
  ON CONFLICT ("key", "scope_level", "scope_id") DO NOTHING
  RETURNING "key", "scope_level", "scope_id", "value", "changed_by", "changed_at"
)
INSERT INTO "event_log" ("id", "event_type", "entity_type", "entity_id", "user_id", "event_data", "created_at")
SELECT gen_random_uuid(), 'setting.set', 'setting', NULL, m."changed_by",
       jsonb_build_object('key', m."key", 'scopeLevel', m."scope_level", 'scopeId', m."scope_id",
                          'before', NULL, 'after', m."value", 'movedFrom', 'dispatch.settings'),
       m."changed_at"
FROM moved m;
