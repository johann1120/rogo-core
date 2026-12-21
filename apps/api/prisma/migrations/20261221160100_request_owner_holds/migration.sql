CREATE TABLE "product"."request_owner_holds" (
    "customer_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "held_by" TEXT NOT NULL,
    "held_at" TIMESTAMPTZ NOT NULL,
    "note" TEXT,
    "paused" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hold_op_id" TEXT NOT NULL,
    "released_at" TIMESTAMPTZ,
    "released_by" TEXT,
    "release_op_id" TEXT,

    CONSTRAINT "request_owner_holds_pkey" PRIMARY KEY ("customer_id","request_id")
);

CREATE INDEX "request_owner_holds_customer_id_released_at_idx" ON "product"."request_owner_holds"("customer_id", "released_at");
