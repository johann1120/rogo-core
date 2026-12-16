-- _plans/one-cr-store.md, Phase 7.2: which change request attempt owns a managed verification
-- run's port block is recorded in the CR store's leases (`change_requests.cr_leases`), beside the
-- preview leases of 6.7. The `rogo.*` labels on the Docker objects still find them (the leftover
-- reaper, the lease's own reconcile); who owns them is read here. A lease is now one per change
-- request and key: `preview` (every row before this one), or `verification:<runId>`.

ALTER TABLE "change_requests"."cr_leases"
    ADD COLUMN "kind" VARCHAR(20) NOT NULL DEFAULT 'preview',
    ADD COLUMN "lease_key" VARCHAR(64) NOT NULL DEFAULT 'preview',
    ADD COLUMN "owner_attempt_id" UUID,
    ADD COLUMN "run_id" UUID,
    ADD COLUMN "project" VARCHAR(64),
    ADD COLUMN "port_base" INTEGER,
    ADD COLUMN "claim_id" VARCHAR(255);

DROP INDEX "change_requests"."cr_leases_cr_id_key";
DROP INDEX "change_requests"."cr_leases_state_idx";

CREATE UNIQUE INDEX "cr_leases_cr_id_lease_key_key" ON "change_requests"."cr_leases"("cr_id", "lease_key");
CREATE UNIQUE INDEX "cr_leases_run_id_key" ON "change_requests"."cr_leases"("run_id");
CREATE INDEX "cr_leases_kind_state_idx" ON "change_requests"."cr_leases"("kind", "state");

ALTER TABLE "change_requests"."cr_leases" ADD CONSTRAINT "cr_leases_kind_check"
    CHECK ("kind" IN ('preview', 'verification'));
ALTER TABLE "change_requests"."cr_leases" ADD CONSTRAINT "cr_leases_key_check"
    CHECK (("kind" = 'preview' AND "lease_key" = 'preview' AND "run_id" IS NULL)
        OR ("kind" = 'verification' AND "run_id" IS NOT NULL
            AND "lease_key" = 'verification:' || "run_id"::text AND "owner_attempt_id" IS NOT NULL));
