-- The history of what `next_to_run` and `unblock_cr` did for a change request
-- (_plans/dispatcher-keeps-work-moving.md 2.1; `IActionHistory`, written by
-- `PrismaActionHistory`): one row per decision in `dispatch.actions`, its `kind` the service
-- (`next_to_run` | `unblock_cr`), so the Dispatcher's own readers — which select its kinds only —
-- never see one. An act is claimed before it is sent: a `pending` row under its `claim_key`, unique
-- among the rows that have one, settled once with what came of it.
--
-- Additive only: every new column is nullable or defaulted, no row is back-filled, and the widened
-- CHECKs keep every value an existing row holds. Code that does not know the columns never selects
-- them, so a rollback reverts the code and keeps the columns and their rows (the older Dispatcher's
-- `actionsSince` reads every kind of a customer, so a rollback that finds history rows must also
-- keep the kind filter, or delete those rows first).
--
-- The column and index statements are `prisma migrate diff` of schema.prisma before and after; the
-- CHECKs and the partial unique index are written by hand (Prisma cannot express them) — keep them
-- when the schema is ever re-baselined.

-- AlterTable
ALTER TABLE "dispatch"."actions" ADD COLUMN     "action" VARCHAR(40),
ADD COLUMN     "claim_key" VARCHAR(300),
ADD COLUMN     "detail" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "fingerprint" VARCHAR(200),
ADD COLUMN     "mode" VARCHAR(10),
ADD COLUMN     "next" VARCHAR(10);

-- CreateIndex
CREATE INDEX "actions_change_request_id_at_idx" ON "dispatch"."actions"("change_request_id", "at");

-- ── By hand: what Prisma does not model ────────────────────────────────────

-- The two services' kinds, and a history entry's two outcomes beside the acts' four (the union
-- with 20261019030000_dispatch_stop_point's).
ALTER TABLE "dispatch"."actions" DROP CONSTRAINT "actions_kind_known";
ALTER TABLE "dispatch"."actions" ADD CONSTRAINT "actions_kind_known"
  CHECK (kind IN ('start', 'switched_on', 'switched_off', 'pause', 'resume', 'resume_interrupted',
                  'release', 'redo', 'next_to_run', 'unblock_cr'));
ALTER TABLE "dispatch"."actions" DROP CONSTRAINT "actions_outcome_known";
ALTER TABLE "dispatch"."actions" ADD CONSTRAINT "actions_outcome_known"
  CHECK (outcome IN ('done', 'refused', 'failed', 'pending', 'suggested', 'none'));

-- A history entry names its change request, its mode and its act; no other kind carries a mode,
-- an act, a claim, a fingerprint or a next.
ALTER TABLE "dispatch"."actions" ADD CONSTRAINT "actions_history_whole"
  CHECK (
    CASE WHEN kind IN ('next_to_run', 'unblock_cr')
      THEN change_request_id IS NOT NULL AND mode IS NOT NULL AND action IS NOT NULL
      ELSE mode IS NULL AND action IS NULL AND claim_key IS NULL AND fingerprint IS NULL
           AND next IS NULL
    END
  );
ALTER TABLE "dispatch"."actions" ADD CONSTRAINT "actions_mode_known"
  CHECK (mode IS NULL OR mode IN ('read', 'act'));
ALTER TABLE "dispatch"."actions" ADD CONSTRAINT "actions_next_known"
  CHECK (next IS NULL OR next IN ('moved', 'same'));

-- One claim per key: two callers reading the same allowance cannot both send.
CREATE UNIQUE INDEX "actions_one_claim_per_key" ON "dispatch"."actions" ("claim_key")
  WHERE claim_key IS NOT NULL;
