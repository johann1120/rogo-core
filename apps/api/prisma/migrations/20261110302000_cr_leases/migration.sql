-- _plans/one-cr-store.md, Phase 6.7: the preview leases become the CR store's leases,
-- `change_requests.cr_leases`, a child of each change request's `cr` row. A table still, not a
-- section of the document: the count of `held` leases covers every change request in this database
-- and is claimed under an advisory lock (`PrismaCrStoreLeases`). Every `preview_leases` row is
-- copied as it stands; `preview_leases` is dropped by
-- 20261110303000_drop_cr_inputs_evidence_preview_leases.

CREATE TABLE "change_requests"."cr_leases" (
    "id" UUID NOT NULL,
    "cr_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "workflow_id" VARCHAR(255) NOT NULL,
    "state" VARCHAR(10) NOT NULL,
    "requested_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acquired_at" TIMESTAMPTZ,
    "attempt_started_at" TIMESTAMPTZ,
    CONSTRAINT "cr_leases_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "cr_leases_cr_id_key" ON "change_requests"."cr_leases"("cr_id");
CREATE INDEX "cr_leases_state_idx" ON "change_requests"."cr_leases"("state");

ALTER TABLE "change_requests"."cr_leases" ADD CONSTRAINT "cr_leases_cr_id_fkey" FOREIGN KEY ("cr_id")
    REFERENCES "change_requests"."cr"("cr_id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "change_requests"."cr_leases" (
    "id", "cr_id", "repository_id", "workflow_id", "state",
    "requested_at", "acquired_at", "attempt_started_at"
)
SELECT p."id", p."change_request_id", p."repository_id", p."workflow_id", p."state",
       p."requested_at", p."acquired_at", p."attempt_started_at"
  FROM "change_requests"."preview_leases" p
  JOIN "change_requests"."cr" d ON d."cr_id" = p."change_request_id";
