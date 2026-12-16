-- Hosted sessions held by any owner, not only a CR's ticket
-- (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4b).
--
-- 1. The session transcript is keyed by the session's key: a CR ticket's id,
--    or `<feature>:<id>`. Every existing row is a ticket's, so its key is its
--    ticket id and nothing it holds changes. `ticket_id` stays, nullable, with
--    its foreign key and its cascade, so a CR's log still goes with its ticket.
-- 2. `hosted_sessions` keeps what resuming a session needs, per key. It is
--    filled from what resume reads today: each ticket's provider session id,
--    and the last session result on its activity record (the budget raise).
--    The ticket's own column is dropped in chunk 4h.
--
-- The CHECK at the end is written by hand: Prisma does not model it and
-- ignores it when it diffs.

-- ── 1. agent_session_events keyed by session ───────────────────────────────

ALTER TABLE "agent_session_events" ADD COLUMN "session_key" VARCHAR(100);
UPDATE "agent_session_events" SET "session_key" = "ticket_id"::text;
ALTER TABLE "agent_session_events" ALTER COLUMN "session_key" SET NOT NULL;

ALTER TABLE "agent_session_events" DROP CONSTRAINT "agent_session_events_pkey";
ALTER TABLE "agent_session_events" ADD CONSTRAINT "agent_session_events_pkey" PRIMARY KEY ("session_key", "seq");
ALTER TABLE "agent_session_events" ALTER COLUMN "ticket_id" DROP NOT NULL;
CREATE INDEX "agent_session_events_ticket_id_idx" ON "agent_session_events"("ticket_id");

-- ── 2. hosted_sessions ─────────────────────────────────────────────────────

CREATE TABLE "hosted_sessions" (
    "key" VARCHAR(100) NOT NULL,
    "owner_feature" VARCHAR(40),
    "owner_id" UUID,
    "status" VARCHAR(20) NOT NULL,
    "provider_session_id" VARCHAR(255),
    "cost_usd" DECIMAL(14,10),
    "last_result_subtype" VARCHAR(50),
    "max_budget_usd" DECIMAL(14,10),
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "hosted_sessions_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "hosted_sessions_status_idx" ON "hosted_sessions"("status");

-- Every ticket a session can resume: the provider's id from the ticket, and
-- the last result the session recorded on its activity record. A pending
-- ticket's session is parked (no process holds it after a deploy); any other
-- ticket's has ended.
INSERT INTO "hosted_sessions"
    ("key", "status", "provider_session_id", "cost_usd", "last_result_subtype", "updated_at")
SELECT
    t."id"::text,
    CASE WHEN t."status" = 'pending' THEN 'parked' ELSE 'ended' END,
    t."provider_session_id",
    CASE
        WHEN jsonb_typeof(ar."output_data"->'sessionResult'->'totalCostUsd') = 'number'
        THEN (ar."output_data"->'sessionResult'->>'totalCostUsd')::numeric(14,10)
    END,
    ar."output_data"->'sessionResult'->>'resultSubtype',
    now()
FROM "interactive_tickets" t
LEFT JOIN "activity_records" ar ON ar."id" = t."activity_record_id"
WHERE t."provider_session_id" IS NOT NULL;

-- ── By hand: what Prisma does not model ────────────────────────────────────

-- A row that names a ticket is that ticket's session.
ALTER TABLE "agent_session_events" ADD CONSTRAINT "agent_session_events_key_is_ticket"
  CHECK ("ticket_id" IS NULL OR "session_key" = "ticket_id"::text);
