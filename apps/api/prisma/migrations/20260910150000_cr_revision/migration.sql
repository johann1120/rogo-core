-- cr-live-updates Phase 0 — one monotonic counter per change request.
--
-- Every write the CR page shows (activity record, phase status, ticket,
-- session, CR status/details) increments it atomically, in the adapter that
-- made the write. The page refetches its snapshot when the number moves and
-- rejects a read stamped below the revision it already holds — so a refetch
-- that raced the write is dropped, not shown. `updated_at` could not do this:
-- it moves only on CR-row writes, and millisecond stamps can tie.

ALTER TABLE "change_requests" ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0;
