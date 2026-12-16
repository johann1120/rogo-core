-- Preview leases (_plans/rogo-preview-cap-and-build.md, Phase 1).
--
-- One row per change request whose `preview_deploy` asked for a preview slot: `held` from the
-- moment a preview is about to start until it is confirmed gone, `waiting` while the cap
-- (`review-and-ship.previews.maxConcurrent`) is full. The count of `held` rows covers every
-- repository in this database, taken under an advisory lock (`PrismaPreviewLeaseStore`). Docker
-- labels are not the source of truth: two CRs checking at once would both see a free slot, and a
-- build takes minutes before any container exists. Deleting the CR deletes its lease.

-- CreateTable
CREATE TABLE "preview_leases" (
    "id" UUID NOT NULL,
    "change_request_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "workflow_id" VARCHAR(255) NOT NULL,
    "state" VARCHAR(10) NOT NULL,
    "requested_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acquired_at" TIMESTAMPTZ,
    "attempt_started_at" TIMESTAMPTZ,

    CONSTRAINT "preview_leases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "preview_leases_change_request_id_key" ON "preview_leases"("change_request_id");

-- CreateIndex
CREATE INDEX "preview_leases_state_idx" ON "preview_leases"("state");

-- AddForeignKey
ALTER TABLE "preview_leases" ADD CONSTRAINT "preview_leases_change_request_id_fkey" FOREIGN KEY ("change_request_id") REFERENCES "change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill (1.8): previews already running when this ships count against the cap. A CR holds a
-- lease when it is not terminal (completed / failed / cancelled) and its LATEST `preview_deploy`
-- record succeeded with a preview URL. The URL test matters: a deploy skipped for want of a
-- `_rogo/deploy.yaml` is also `success`, with `previewUrl` null, and started nothing. An older
-- success followed by a failed or running attempt does not count — the latest attempt decides.
-- `workflow_id` is derived, never stored on the CR: one workflow per CR, `'cr-' || id`
-- (`core/domain/workflow-id.ts`).
INSERT INTO "preview_leases" (
    "id", "change_request_id", "repository_id", "workflow_id", "state",
    "requested_at", "acquired_at", "attempt_started_at"
)
SELECT
    gen_random_uuid(),
    cr."id",
    cr."repository_id",
    'cr-' || cr."id",
    'held',
    latest."created_at",
    COALESCE(latest."completed_at", latest."created_at"),
    COALESCE(latest."started_at", latest."created_at")
FROM "change_requests" cr
JOIN (
    SELECT DISTINCT ON (ar."change_request_id")
        ar."change_request_id", ar."status", ar."output_data",
        ar."created_at", ar."started_at", ar."completed_at"
    FROM "activity_records" ar
    WHERE ar."activity_type" = 'preview_deploy'
    ORDER BY ar."change_request_id", ar."created_at" DESC, ar."id" DESC
) latest ON latest."change_request_id" = cr."id"
WHERE cr."status" NOT IN ('completed', 'failed', 'cancelled')
  AND latest."status" = 'success'
  AND latest."output_data"->>'previewUrl' IS NOT NULL;
