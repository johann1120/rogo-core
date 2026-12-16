-- Overlapping work waits (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, 5.4):
-- a permission to run two change requests together also lapses when the EARLIER one's declared
-- functional areas change, or when a hierarchy change (or further work) makes new pairs meet.
-- So a grant keeps two more facts beside the later one's declared functional areas:
--
-- - `earlier_declared_at_grant`: the earlier change request's declared functional area ids at
--   the grant, resolved and sorted like `declared_at_grant` (`hold.ts` `declaredKeyOf`);
-- - `met_at_grant`: the later one's functional areas where the two met at the grant (`metOf`).
--   The permission lapses once they meet anywhere outside it.
--
-- Existing rows were granted without these facts, so what the person saw cannot be rebuilt for
-- them. An empty default cannot stand in for "unknown": an empty `met_at_grant` is also what a
-- grant for a pair that did not meet yet keeps, and reading it as "no check" would let a pair
-- that comes to meet later run together unseen. They are lapsed instead — revoked here, by
-- `system:migration` — which fails safe: the later change request waits again, and the person
-- grants it anew from the report, which keeps both facts. The rows are a day old and only on
-- local stacks; the defaults exist for those revoked rows, not for new grants (the adapter
-- always writes both).

-- AlterTable
ALTER TABLE "dispatch"."permissions" ADD COLUMN     "earlier_declared_at_grant" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "met_at_grant" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- ── By hand: what Prisma does not model ────────────────────────────────────

UPDATE "dispatch"."permissions"
SET "revoked_by" = 'system:migration', "revoked_at" = CURRENT_TIMESTAMP
WHERE "revoked_at" IS NULL;

ALTER TABLE "dispatch"."permissions" ADD CONSTRAINT "permissions_earlier_declared_present"
  CHECK (earlier_declared_at_grant IS NOT NULL);
ALTER TABLE "dispatch"."permissions" ADD CONSTRAINT "permissions_met_present"
  CHECK (met_at_grant IS NOT NULL);
