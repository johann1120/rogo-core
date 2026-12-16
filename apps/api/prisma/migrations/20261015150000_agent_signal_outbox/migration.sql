-- The signal outbox (_plans/change-request-agent-interface.md, Phase 5, 5.3).
--
-- Schema `agent_interface`:
-- - `agent_signal_outbox`: every `cr.signal.*` the watch decides
--   (`change-requests/core/agent-interface/watch.ts`), written once under its cause key — the
--   ticket, the park and its attempt, or the terminal transition — before it is published to
--   `rogo:events`. The unique cause key makes a second source event of the same cause (a
--   `ticket.opened` and the `cr.human.requested` of one wait) write nothing. The row's id is the
--   published event's `eventId`, which bot hooks dedupe on. `published_at` is null until the
--   relay published it; boot and the sweep publish what is unpublished, one process at a time
--   (an advisory lock), counting failed tries in `attempts`. `seq` orders newest-first reads.
--   `data` is ids, the state, the cause, the suggested tool and a pending approval's link — never
--   record content (rule.bot-hooks-signed-and-scoped).
--
-- Plain ids, no foreign keys: a signal outlives its change request. The partial index and the
-- CHECK at the end are written by hand: Prisma does not model them — keep them when the schema is
-- ever re-baselined.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "agent_interface";

-- CreateTable
CREATE TABLE "agent_interface"."agent_signal_outbox" (
    "id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "type" VARCHAR(40) NOT NULL,
    "change_request_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "cause_key" VARCHAR(1000) NOT NULL,
    "data" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,

    CONSTRAINT "agent_signal_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "agent_signal_outbox_seq_key" ON "agent_interface"."agent_signal_outbox"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "agent_signal_outbox_cause_key_key" ON "agent_interface"."agent_signal_outbox"("cause_key");

-- CreateIndex
CREATE INDEX "agent_signal_outbox_change_request_id_seq_idx" ON "agent_interface"."agent_signal_outbox"("change_request_id", "seq" DESC);

-- CreateIndex
CREATE INDEX "agent_signal_outbox_type_seq_idx" ON "agent_interface"."agent_signal_outbox"("type", "seq" DESC);

-- Hand-written: what the relay reads, oldest first.
CREATE INDEX "agent_signal_outbox_unpublished" ON "agent_interface"."agent_signal_outbox"("seq") WHERE "published_at" IS NULL;

-- Hand-written: the seven signal types.
ALTER TABLE "agent_interface"."agent_signal_outbox" ADD CONSTRAINT "agent_signal_outbox_type_check"
  CHECK (type IN ('cr.signal.needs_you', 'cr.signal.stuck', 'cr.signal.failed', 'cr.signal.stranded',
                  'cr.signal.ready', 'cr.signal.ended', 'cr.signal.finished'));
