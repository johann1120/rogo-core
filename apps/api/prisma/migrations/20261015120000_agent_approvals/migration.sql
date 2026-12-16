-- Agent approvals (_plans/change-request-agent-interface.md, Phase 2, 2.1).
--
-- Schema `agent_approvals`:
-- - `agent_action_requests`: an agent's call the policy gates, about one subject (a change request
--   or a work item). `pending` until a person approves or rejects it, its requester withdraws it,
--   or the sweep expires it past `expires_at`. An approve claims it in one conditional UPDATE
--   (`pending -> claimed`, one winner, with the approving person, `claimed_at` and a durable
--   `execution_id`), runs the stored call once, and records `approved` or `failed` with `result`.
--   A `claimed` row whose execution was interrupted is recovered by its execution id. `facts` is
--   the fingerprint the request was made on; a call on a subject that moved is refused STALE.
-- - `leases`: one sweep pass (expiry and recovery) at a time across processes.
--
-- The subject, the requester and the person are plain ids. The partial unique index and the
-- CHECKs at the end are written by hand: Prisma does not model them — keep them when the schema
-- is ever re-baselined. Other parts of the plan (the signal outbox, the nullable bot hook customer,
-- the failure classification) arrive in their own migrations.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "agent_approvals";

-- CreateTable
CREATE TABLE "agent_approvals"."agent_action_requests" (
    "id" UUID NOT NULL,
    "subject_kind" VARCHAR(20) NOT NULL,
    "subject_id" UUID NOT NULL,
    "tool" VARCHAR(100) NOT NULL,
    "args" JSONB NOT NULL,
    "facts" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "requested_by" VARCHAR(255) NOT NULL,
    "dedupe_key" VARCHAR(64) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "decided_by" VARCHAR(255),
    "decided_at" TIMESTAMPTZ,
    "claimed_at" TIMESTAMPTZ,
    "execution_id" UUID,
    "result" JSONB,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "agent_action_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_approvals"."leases" (
    "key" VARCHAR(100) NOT NULL,
    "holder" VARCHAR(255) NOT NULL,
    "until" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "leases_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "agent_action_requests_status_expires_at_idx" ON "agent_approvals"."agent_action_requests"("status", "expires_at");

-- CreateIndex
CREATE INDEX "agent_action_requests_subject_kind_subject_id_idx" ON "agent_approvals"."agent_action_requests"("subject_kind", "subject_id");

-- CreateIndex
CREATE INDEX "agent_action_requests_requested_by_status_idx" ON "agent_approvals"."agent_action_requests"("requested_by", "status");

-- Hand-written: one pending request per identical call (requester, tool, subject, args, facts).
CREATE UNIQUE INDEX "agent_action_requests_one_pending_per_call" ON "agent_approvals"."agent_action_requests"("dedupe_key") WHERE "status" = 'pending';

-- Hand-written: the subject kinds and the statuses.
ALTER TABLE "agent_approvals"."agent_action_requests" ADD CONSTRAINT "agent_action_requests_subject_kind_check"
  CHECK (subject_kind IN ('change_request', 'work_item'));
ALTER TABLE "agent_approvals"."agent_action_requests" ADD CONSTRAINT "agent_action_requests_status_check"
  CHECK (status IN ('pending', 'claimed', 'approved', 'rejected', 'withdrawn', 'expired', 'failed'));
-- A claimed or approved request has its approving person, claim time and execution id.
ALTER TABLE "agent_approvals"."agent_action_requests" ADD CONSTRAINT "agent_action_requests_claim_check"
  CHECK (status NOT IN ('claimed', 'approved') OR (decided_by IS NOT NULL AND claimed_at IS NOT NULL AND execution_id IS NOT NULL));
