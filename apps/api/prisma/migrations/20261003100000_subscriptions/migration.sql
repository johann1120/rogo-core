-- Subscriptions and their leases (_plans/subscription-fallback/design.md, D1, D8).
--
-- One row per subscription harness (Claude Code today; Codex and Grok later), created by the seed
-- from the harness declarations and never rewritten by it. A lease is a slot held on one; a run
-- that dies leaves a lease that expires on its own. Nothing here holds a login.

-- CreateTable
CREATE TABLE "subscriptions" (
    "harness" VARCHAR(50) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "max_concurrent" INTEGER NOT NULL DEFAULT 1,
    "min_percent_left" INTEGER NOT NULL DEFAULT 10,
    "cooldown_until" TIMESTAMPTZ,
    "cooldown_reason" VARCHAR(32),
    "cooldown_model" VARCHAR(255),
    "usage" JSONB,
    "usage_observed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("harness")
);

-- CreateTable
CREATE TABLE "subscription_leases" (
    "id" UUID NOT NULL,
    "harness" VARCHAR(50) NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "holder" VARCHAR(255) NOT NULL,
    "acquired_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "subscription_leases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "subscription_leases_harness_expires_at_idx" ON "subscription_leases"("harness", "expires_at");

-- AddForeignKey
ALTER TABLE "subscription_leases" ADD CONSTRAINT "subscription_leases_harness_fkey" FOREIGN KEY ("harness") REFERENCES "subscriptions"("harness") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── By hand: what Prisma does not model ────────────────────────────────────

ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_max_concurrent_positive"
  CHECK (max_concurrent >= 1);
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_min_percent_left_range"
  CHECK (min_percent_left BETWEEN 0 AND 100);
ALTER TABLE "subscription_leases" ADD CONSTRAINT "subscription_leases_kind_known"
  CHECK (kind IN ('headless', 'text', 'usage_probe'));
