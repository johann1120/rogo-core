-- Overlapping work waits (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, 5.2 and
-- 5.4): what the Dispatcher keeps beside its switch, judgements, dismissals and log.
--
-- - `permissions`: a person let the later change request run beside the earlier one although
--   their functional areas meet, with the later one's declared functional areas when granted
--   (it lapses when that scope changes). A second grant for the pair revokes the first.
-- - `merges_seen`: a change request's merge the Dispatcher saw land; what releases the work that
--   waits for it. The first sighting stands.
-- - `pauses`: a change request the Dispatcher paused for an overlap; it resumes only these.
-- - `actions.kind` gains `pause` and `resume`.
--
-- Every id pointing outside `dispatch` is a plain id with no foreign key. The partial unique
-- indexes and the CHECKs at the end are written by hand: Prisma does not model them — keep them
-- when the schema is ever re-baselined.

-- CreateTable
CREATE TABLE "dispatch"."permissions" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "earlier_change_request_id" UUID NOT NULL,
    "later_change_request_id" UUID NOT NULL,
    "declared_at_grant" TEXT[],
    "granted_by" TEXT NOT NULL,
    "granted_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_by" TEXT,
    "revoked_at" TIMESTAMPTZ,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispatch"."merges_seen" (
    "change_request_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "sha" TEXT NOT NULL,
    "seen_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "merges_seen_pkey" PRIMARY KEY ("change_request_id")
);

-- CreateTable
CREATE TABLE "dispatch"."pauses" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "waits_for" TEXT[],
    "paused_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resumed_at" TIMESTAMPTZ,

    CONSTRAINT "pauses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "permissions_customer_id_granted_at_idx" ON "dispatch"."permissions"("customer_id", "granted_at");

-- CreateIndex
CREATE INDEX "merges_seen_customer_id_idx" ON "dispatch"."merges_seen"("customer_id");

-- CreateIndex
CREATE INDEX "pauses_customer_id_paused_at_idx" ON "dispatch"."pauses"("customer_id", "paused_at");

-- ── By hand: what Prisma does not model ────────────────────────────────────

-- At most one live (unrevoked) permission per pair.
CREATE UNIQUE INDEX "permissions_one_live_per_pair" ON "dispatch"."permissions"("earlier_change_request_id", "later_change_request_id") WHERE "revoked_at" IS NULL;

-- At most one live (not resumed) Dispatcher pause per change request.
CREATE UNIQUE INDEX "pauses_one_live_per_cr" ON "dispatch"."pauses"("change_request_id") WHERE "resumed_at" IS NULL;

ALTER TABLE "dispatch"."permissions" ADD CONSTRAINT "permissions_pair_distinct"
  CHECK (earlier_change_request_id <> later_change_request_id);
ALTER TABLE "dispatch"."permissions" ADD CONSTRAINT "permissions_declared_present"
  CHECK (declared_at_grant IS NOT NULL);
ALTER TABLE "dispatch"."permissions" ADD CONSTRAINT "permissions_revoked_whole"
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL));
ALTER TABLE "dispatch"."pauses" ADD CONSTRAINT "pauses_waits_for_present"
  CHECK (waits_for IS NOT NULL);

ALTER TABLE "dispatch"."actions" DROP CONSTRAINT "actions_kind_known";
ALTER TABLE "dispatch"."actions" ADD CONSTRAINT "actions_kind_known"
  CHECK (kind IN ('start', 'switched_on', 'switched_off', 'pause', 'resume'));
