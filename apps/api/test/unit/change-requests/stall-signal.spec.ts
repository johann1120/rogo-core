// A Dispatcher stall's signal (_plans/dispatcher-keeps-work-moving.md 5.4): one `cr.signal.stuck` on
// its root per stall, carrying the one action and its evidence, `next_to_run` suggested; the same
// stall written twice is one row.

import { describe, expect, it } from 'vitest';

import { writeStallSignal } from '../../../src/change-requests/features/stall-signal.js';
import { InMemorySignalOutbox } from '../../../src/platform/core/agent-signals/__fakes__/InMemorySignalOutbox.js';

const STALL = {
  customerId: '00000000-0000-4000-8000-00000000c001',
  changeRequestId: '00000000-0000-4000-8000-000000000017',
  action: 'its code is committed — a person approves the redo of its detailed_design',
  evidence: { state: 'paused', held: ['CR-17', 'CR-16'] },
};

describe('writeStallSignal', () => {
  it('writes one cr.signal.stuck on the root, naming the action and its evidence', async () => {
    const outbox = new InMemorySignalOutbox();
    await writeStallSignal(outbox, STALL);
    await writeStallSignal(outbox, STALL);
    const rows = outbox.rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'cr.signal.stuck',
      changeRequestId: STALL.changeRequestId,
      data: {
        state: 'stuck',
        suggestedTool: 'next_to_run',
        stall: { action: STALL.action, evidence: STALL.evidence },
      },
    });
  });

  it('a stall with another action is a new signal', async () => {
    const outbox = new InMemorySignalOutbox();
    await writeStallSignal(outbox, STALL);
    await writeStallSignal(outbox, { ...STALL, action: 'fix its code map' });
    expect(outbox.rows).toHaveLength(2);
  });
});
