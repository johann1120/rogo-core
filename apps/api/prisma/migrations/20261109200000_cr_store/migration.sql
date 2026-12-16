-- _plans/one-cr-store.md, Phase 3: the CR store's document and its outbox. One `cr` row per change
-- request — backfilled here for every existing one (an empty document, version 0, the generation
-- its state projection is at, its status and park as the index), created with every new one.

CREATE TABLE "change_requests"."cr" (
    "cr_id" UUID NOT NULL,
    "doc" JSONB NOT NULL DEFAULT '{}',
    "generation" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "status" VARCHAR(100) NOT NULL,
    "waiting_on" VARCHAR(40),
    "customer_id" UUID,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cr_pkey" PRIMARY KEY ("cr_id")
);

CREATE INDEX "cr_customer_id_waiting_on_idx" ON "change_requests"."cr"("customer_id", "waiting_on");

ALTER TABLE "change_requests"."cr" ADD CONSTRAINT "cr_cr_id_fkey" FOREIGN KEY ("cr_id")
    REFERENCES "change_requests"."change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "change_requests"."cr_outbox" (
    "id" UUID NOT NULL,
    "cr_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "op_id" VARCHAR(300) NOT NULL,
    "change" JSONB NOT NULL,
    "at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "exported_at" TIMESTAMPTZ,
    CONSTRAINT "cr_outbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "cr_outbox_cr_id_op_id_key" ON "change_requests"."cr_outbox"("cr_id", "op_id");
CREATE UNIQUE INDEX "cr_outbox_cr_id_version_key" ON "change_requests"."cr_outbox"("cr_id", "version");
CREATE INDEX "cr_outbox_exported_at_idx" ON "change_requests"."cr_outbox"("exported_at");

ALTER TABLE "change_requests"."cr_outbox" ADD CONSTRAINT "cr_outbox_cr_id_fkey" FOREIGN KEY ("cr_id")
    REFERENCES "change_requests"."cr"("cr_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: every change request, its generation from its state projection (0 without one).
INSERT INTO "change_requests"."cr" ("cr_id", "doc", "generation", "version", "status", "waiting_on", "customer_id")
SELECT c."id",
       '{}'::jsonb,
       COALESCE(s."generation", 0),
       0,
       c."status",
       s."state"->'park'->>'kind',
       pd."customer_id"
  FROM "change_requests"."change_requests" c
  LEFT JOIN "change_requests"."cr_state" s ON s."cr_id" = c."id"
  LEFT JOIN "organization"."repositories" r ON r."id" = c."repository_id"
  LEFT JOIN "organization"."projects" pj ON pj."id" = r."project_id"
  LEFT JOIN "organization"."products" pd ON pd."id" = pj."product_id";
