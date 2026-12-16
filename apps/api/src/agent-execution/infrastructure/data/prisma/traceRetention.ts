// G7 retention — a scheduled reaper that deletes captured agent turns (the durable, queryable
// store of record) past the configured TTL, with capture-aware retention: a change request's turn
// the Run Recorder has not captured yet is kept up to a hold past the TTL (`agentTurnExpires`,
// `PrismaAgentTraceRepository.deleteOlderThan`). Mirrors github/reconciler's start/stop shape. The
// timer is unref'd so it never holds the process open.
//
// one-cr-store 9.4: the disk half is retired. It walked DATA_DIR for `trace.ndjson` files while
// the traces sat in worktrees under SOURCE_ROOT, so it never removed one; a run's turns are now
// appended to its attempt in the store and nothing is written to disk.

import { getLogger } from '../../../../logger.js';
import { noteSweepFailure, startSweep } from '../../../../run-context.js';
import { getAgentTraceRepository } from '../../../core/ports/AgentTraceRepository.port.js';

const DAY_MS = 86_400_000;

export async function sweepAgentTraces(retentionDays: number): Promise<number> {
  const before = new Date(Date.now() - retentionDays * DAY_MS);
  const dbRemoved = await getAgentTraceRepository().deleteOlderThan(before);
  if (dbRemoved > 0) {
    getLogger().info(
      { dbRemoved, retentionDays, before: before.toISOString() },
      'agent_trace.retention.swept',
    );
  }
  return dbRemoved;
}

// Start the periodic sweep. Disabled (no-op stop) when interval or retention is
// 0 — matching the explicit-off semantics of the webhook reconciler.
export function startTraceRetentionSweep(intervalMs: number, retentionDays: number): () => void {
  if (intervalMs <= 0 || retentionDays <= 0) {
    getLogger().info({ intervalMs, retentionDays }, 'agent_trace.retention.disabled');
    return () => {
      /* no-op */
    };
  }
  const sweep = startSweep({
    name: 'agent_trace_retention',
    intervalMs,
    initial: false,
    overlap: 'allow',
    shutdown: 'drain',
    work: () =>
      sweepAgentTraces(retentionDays).catch((error: unknown) => {
        noteSweepFailure();
        getLogger().warn({ err: error }, 'agent_trace.retention.failed');
      }),
  });
  getLogger().info({ intervalMs, retentionDays }, 'agent_trace.retention.started');
  return () => {
    sweep.stop();
  };
}
