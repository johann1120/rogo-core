-- The work signal sweep's lease (_plans/work-tracking-agent-interface.md, 4.2).
--
-- Schema `agent_interface`:
-- - `leases`: one reconciliation pass at a time across api processes — the work signal sweep
--   (`work-tracking/core/agent-interface/signals.ts`) takes the row `work_signal_sweep` for a pass
--   and gives it back after; a crashed holder's lapses at `until`. One row per sweep, by key, so a
--   later sweep of either agent interface takes a row of its own.

-- CreateTable
CREATE TABLE "agent_interface"."leases" (
    "key" VARCHAR(100) NOT NULL,
    "holder" VARCHAR(255) NOT NULL,
    "until" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "leases_pkey" PRIMARY KEY ("key")
);
