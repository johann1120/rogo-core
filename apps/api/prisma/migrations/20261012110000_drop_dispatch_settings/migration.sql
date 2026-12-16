-- The Dispatcher's old switch table goes (_plans/settings-registry/settings-registry.md, 6.1b):
-- `dispatching-the-work.acts` in `setting_overrides` is the only switch, and `setActs` no longer
-- writes `dispatch.settings` beside it. Shipped in the same release as the move (operator,
-- 2026-10-11): `20261012100000_dispatch_acts_to_setting_overrides` sorts first and copies every row
-- with its history in the same deploy, so nothing is lost. A rollback across both migrations
-- refuses, as any migration boundary does.
--
-- Nothing else depends on the table: no foreign key, view or trigger names it (it was created
-- stand-alone in `20260929010000_dispatch`, and only the copy migration reads it).

-- DropTable
DROP TABLE "dispatch"."settings";
