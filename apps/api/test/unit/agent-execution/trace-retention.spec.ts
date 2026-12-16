// The trace sweep's database half (one-cr-store 9.4), on the fakes: the turns of a run expire past
// the retention, a change request's turn awaiting its capture is kept up to the hold, a feature's
// run outside a change request expires with no attempt to wait for — and nothing on disk is
// looked at (the disk half is retired: `sweepAgentTraces` takes no directory).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PersistableAgentTurn } from '../../../src/agent-execution/core/domain/agent-trace.js';
import {
  agentTurnExpires,
  TURN_HOLD_MS,
} from '../../../src/agent-execution/core/domain/agent-turn-retention.js';
import {
  registerAgentTraceRepository,
  resetAgentTraceRepository,
} from '../../../src/agent-execution/core/ports/AgentTraceRepository.port.js';
import { sweepAgentTraces } from '../../../src/agent-execution/infrastructure/data/prisma/traceRetention.js';
import { FakeAgentTraceRepository } from '../../../src/shared/core/ports/__fakes__/FakeAgentTraceRepository.js';

const DAY = 86_400_000;
const NOW = new Date('2026-11-10T12:00:00.000Z');
const RETENTION_DAYS = 14;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

// A turn as the fake files it: created when it started.
function turn(at: Date): PersistableAgentTurn {
  return {
    index: 1,
    textBytes: 0,
    toolCalls: [],
    startedAt: at.toISOString(),
    endedAt: at.toISOString(),
    flags: [],
  };
}

describe('agentTurnExpires', () => {
  const before = ago(RETENTION_DAYS);
  it('keeps a turn younger than the cutoff, whoever owns it', () => {
    expect(
      agentTurnExpires(
        { createdAt: ago(1), activityRecordId: null, captured: false, recorded: false },
        before,
      ),
    ).toBe(false);
  });
  it('expires an old turn of a feature’s run outside a change request', () => {
    expect(
      agentTurnExpires(
        { createdAt: ago(20), activityRecordId: null, captured: false, recorded: true },
        before,
      ),
    ).toBe(true);
  });
  it('keeps an old turn whose recorded attempt awaits its capture, up to the hold', () => {
    const awaiting = { activityRecordId: 'a', captured: false, recorded: true };
    expect(agentTurnExpires({ ...awaiting, createdAt: ago(20) }, before)).toBe(false);
    expect(
      agentTurnExpires(
        { ...awaiting, createdAt: new Date(before.getTime() - TURN_HOLD_MS - 1) },
        before,
      ),
    ).toBe(true);
  });
  it('expires an old turn once its attempt is captured, or when it is not recorded', () => {
    expect(
      agentTurnExpires(
        { createdAt: ago(20), activityRecordId: 'a', captured: true, recorded: true },
        before,
      ),
    ).toBe(true);
    expect(
      agentTurnExpires(
        { createdAt: ago(20), activityRecordId: 'a', captured: false, recorded: false },
        before,
      ),
    ).toBe(true);
  });
});

describe('sweepAgentTraces — the database half', () => {
  let repo: FakeAgentTraceRepository;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    repo = new FakeAgentTraceRepository();
    registerAgentTraceRepository(repo);
  });
  afterEach(() => {
    vi.useRealTimers();
    resetAgentTraceRepository();
  });

  async function record(at: Date, owner: 'awaiting' | 'captured' | 'feature' | 'fresh') {
    await (owner === 'feature'
      ? repo.recordTurns({
          agentSessionId: `s-${owner}`,
          owner: {
            kind: 'feature',
            feature: 'cr-intake',
            id: 'intake-1',
            customerId: 'customer-1',
          },
          correlationId: null,
          turns: [turn(at)],
        })
      : repo.recordTurns({
          agentSessionId: `s-${owner}`,
          activityRecordId: `attempt-${owner}`,
          changeRequestId: 'cr-1',
          correlationId: null,
          turns: [turn(at)],
        }));
  }

  it('expires what is past the retention and keeps a turn awaiting its capture', async () => {
    await record(ago(20), 'awaiting');
    await record(ago(20), 'captured');
    await record(ago(20), 'feature');
    await record(ago(1), 'fresh');
    repo.retentionOf = (attempt) => ({
      captured: attempt === 'attempt-captured',
      recorded: true,
    });
    vi.setSystemTime(NOW);

    expect(await sweepAgentTraces(RETENTION_DAYS)).toBe(2);
    expect(
      repo.rows.map((row) => row.activityRecordId ?? '').toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['attempt-awaiting', 'attempt-fresh']);

    // A hold later, the turn that never got its capture goes too; the younger one, now past the
    // retention too but not yet past its hold, still waits for its capture.
    vi.setSystemTime(new Date(NOW.getTime() + TURN_HOLD_MS + DAY));
    expect(await sweepAgentTraces(RETENTION_DAYS)).toBe(1);
    expect(repo.rows.map((row) => row.activityRecordId)).toEqual(['attempt-fresh']);
  });
});
