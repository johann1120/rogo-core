-- Bot hooks (_plans/cr-retro/improvement-bot.md, 2.2).
--
-- Schema `bot_hooks`: a customer's System subscribes a URL to some event types; each event of its
-- customer becomes one delivery in the outbox, unique per subscription, event and redelivery, so a
-- redelivered stream message writes nothing new. The dispatcher posts a due delivery signed with
-- its subscription's secret (kept AES-256-GCM sealed), retries it with backoff and gives it up
-- after 24 h; its passes run one at a time under the lease row in `settings`. System, customer and
-- event ids are plain ids.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "bot_hooks";

-- CreateTable
CREATE TABLE "bot_hooks"."subscriptions" (
    "id" UUID NOT NULL,
    "system_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "events" TEXT[],
    "secret_sealed" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" VARCHAR(255),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bot_hooks"."deliveries" (
    "id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "event_id" VARCHAR(255) NOT NULL,
    "redelivery" INTEGER NOT NULL DEFAULT 0,
    "type" VARCHAR(100) NOT NULL,
    "body" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_at" TIMESTAMPTZ,
    "delivered_at" TIMESTAMPTZ,
    "given_up_at" TIMESTAMPTZ,
    "last_attempt_at" TIMESTAMPTZ,
    "last_status" INTEGER,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seq" BIGSERIAL NOT NULL,

    CONSTRAINT "deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bot_hooks"."settings" (
    "key" VARCHAR(100) NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "subscriptions_customer_id_active_idx" ON "bot_hooks"."subscriptions"("customer_id", "active");

-- CreateIndex
CREATE INDEX "subscriptions_system_id_idx" ON "bot_hooks"."subscriptions"("system_id");

-- CreateIndex
CREATE INDEX "deliveries_next_at_idx" ON "bot_hooks"."deliveries"("next_at");

-- CreateIndex
CREATE INDEX "deliveries_subscription_id_seq_idx" ON "bot_hooks"."deliveries"("subscription_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "deliveries_subscription_id_event_id_redelivery_key" ON "bot_hooks"."deliveries"("subscription_id", "event_id", "redelivery");

-- AddForeignKey
ALTER TABLE "bot_hooks"."deliveries" ADD CONSTRAINT "deliveries_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "bot_hooks"."subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
