// The `workflows.replay` readiness check (_plans/developer-loop-speed-and-judge-convergence.md
// 7.3): non-blocking, read from the invariant monitor's last sweep — failed when it found a
// workflow task that cannot replay or when the sweep stopped coming, passed (saying why) when the
// monitor does not run in this process or has not swept yet.

import { describe, expect, it } from 'vitest';
import { aggregateSystemStatus } from '../../../src/platform/core/domain/system-status.js';
import {
  type WorkflowTaskSweep,
  WorkflowTaskSweepReadinessCheck,
} from '../../../src/platform/core/health/WorkflowTaskSweepReadinessCheck.js';

const NOW = Date.parse('2026-10-27T22:00:00.000Z');
const MIN = 60_000;

function check(sweep: WorkflowTaskSweep | null, intervalMs = MIN) {
  return new WorkflowTaskSweepReadinessCheck({
    lastSweep: () => sweep,
    intervalMs,
    now: () => NOW,
  });
}

function sweptAgo(ms: number, stuck: WorkflowTaskSweep['stuck'] = []): WorkflowTaskSweep {
  return { at: new Date(NOW - ms), probed: 3, stuck };
}

const CR_12 = {
  changeRequestId: '2bdb18e9-4308-4701-987b-b20ea6cf412a',
  crNumber: 12,
  attempt: 41,
  reason: 'Nondeterminism error',
};

describe('WorkflowTaskSweepReadinessCheck', () => {
  it('is the non-blocking `workflows.replay` check', () => {
    const subject = check(null);
    expect(subject.id).toBe('workflows.replay');
    expect(subject.blocking).toBe(false);
  });

  it('fails, naming the CR, its attempt and reason, when the last sweep found one stuck', async () => {
    const out = await check(sweptAgo(30_000, [CR_12])).run();
    expect(out.passed).toBe(false);
    expect(out.detail).toBe(
      'The sweep 30 s ago found 1 workflow(s) that cannot replay: CR-12 (workflow task attempt 41: Nondeterminism error). Redo the change request from its step.',
    );
    expect(out.fix).toEqual({
      label: 'Redo CR-12',
      href: `/change-requests/${CR_12.changeRequestId}?act=redo`,
    });
    // Non-blocking: degraded, never down.
    expect(aggregateSystemStatus([{ passed: out.passed, blocking: false }])).toBe('degraded');
  });

  it('passes with the sweep age and count when nothing is stuck', async () => {
    const out = await check(sweptAgo(45_000)).run();
    expect(out).toEqual({
      passed: true,
      detail: 'The sweep 45 s ago asked 3 workflow(s); none fails to replay.',
    });
  });

  it('fails when the sweep stopped coming (older than three intervals)', async () => {
    const out = await check(sweptAgo(10 * MIN)).run();
    expect(out.passed).toBe(false);
    expect(out.detail).toContain('last sweep was 10 min ago (it sweeps every 60 s)');
  });

  it('passes before the first sweep, saying when it comes', async () => {
    const out = await check(null).run();
    expect(out).toEqual({
      passed: true,
      detail: 'No sweep yet: the invariant monitor sweeps every 60 s.',
    });
  });

  it('passes, saying so, where the monitor does not run in this process', async () => {
    const out = await check(null, 0).run();
    expect(out.passed).toBe(true);
    expect(out.detail).toContain('INVARIANT_MONITOR_INTERVAL_MS is 0');
  });
});
