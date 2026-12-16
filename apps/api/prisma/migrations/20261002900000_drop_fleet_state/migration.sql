-- The Fleet Map is removed, and `fleet_state`, the read model only it and the
-- tenant-isolation check read, goes with it. Every row was a projection of the
-- event log (`event_logs`), so nothing is lost.
--
-- A rollback to a SHA from before this migration runs a fleet consumer whose
-- writes fail on the missing table; the rest of that deploy is unaffected.
DROP TABLE "fleet_state";
