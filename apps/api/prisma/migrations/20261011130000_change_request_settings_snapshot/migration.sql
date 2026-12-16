-- A change request's frozen settings (_plans/settings-registry/settings-registry.md, 1.3 and
-- Phase 3): the values of its change-request policy settings, taken once when it starts, keyed by
-- setting key and never changed after — redo and resume reuse them. NULL is a change request
-- started before the freeze existed: it reads the code defaults, never today's overrides. No
-- backfill, for that reason.

-- AlterTable
ALTER TABLE "change_requests" ADD COLUMN "settings_snapshot" JSONB;
