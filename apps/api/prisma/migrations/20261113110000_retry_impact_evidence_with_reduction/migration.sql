-- Evidence reduction changes what an assessment can serve. Terminal capacity
-- refusals from before this capability need one fresh attempt; enqueue/due
-- otherwise keep them unsupported forever for the same source identity.
-- Preserve the epoch, prior attempt receipts, source fences, failed judgement
-- and daily budget. The normal worker revalidates the source and claims the
-- next epoch, with the usual per-customer concurrency and budget checks.
UPDATE dispatch.change_impact_jobs
SET state = 'queued', attempts = 0, retry_at = CURRENT_TIMESTAMP,
    updated_at = CURRENT_TIMESTAMP
WHERE state = 'unsupported' AND failure_class = 'evidence_unsupported';
