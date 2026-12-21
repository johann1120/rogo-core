CREATE TABLE "product"."work_policies" (
    "customer_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "accept" VARCHAR(10) NOT NULL,
    "start" VARCHAR(10) NOT NULL,
    "release" VARCHAR(10) NOT NULL,
    "accept_set_by" TEXT,
    "start_set_by" TEXT,
    "release_set_by" TEXT,
    "version" INTEGER NOT NULL,
    "changed_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "work_policies_pkey" PRIMARY KEY ("customer_id","product_id")
);

CREATE INDEX "work_policies_accept_idx" ON "product"."work_policies"("accept");

CREATE INDEX "work_policies_start_idx" ON "product"."work_policies"("start");

CREATE INDEX "work_policies_release_idx" ON "product"."work_policies"("release");
