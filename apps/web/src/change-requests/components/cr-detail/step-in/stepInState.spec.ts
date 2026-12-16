// 04-join-any-session, "Web": what the step-in bar shows for one run, from its record, the change
// request's status and its step-ins.

import type { StepInWire } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { openCopiesOf, stepInBarState } from './stepInState';

function stepIn(over: Partial<StepInWire> = {}): StepInWire {
  return {
    id: 'si-1',
    changeRequestId: 'cr-1',
    activityRecordId: 'rec-1',
    stepKey: 'design--solution_architect/cycle-1',
    phaseId: null,
    mode: 'steer',
    requestedBy: 'ann',
    conversationId: 'conv-1',
    outcome: 'pending',
    requestedAt: '2026-10-19T09:00:00.000Z',
    stoppedAt: null,
    endedAt: null,
    stopWaitMs: null,
    carryOnMessage: null,
    carriedOnBy: null,
    carriedOnAt: null,
    carryOnRecordId: null,
    carryOnResumed: null,
    ...over,
  };
}

const RUNNING = { recordId: 'rec-1', recordStatus: 'in_progress', crStatus: 'design' };

describe('stepInBarState', () => {
  it('offers a step-in on a running run nobody stepped into, and nothing on an ended one', () => {
    expect(stepInBarState({ ...RUNNING, stepIns: [] })).toEqual({ kind: 'offer' });
    expect(stepInBarState({ ...RUNNING, recordStatus: 'success', stepIns: [] })).toEqual({
      kind: 'none',
    });
    // Another run's step-in, or a copy, is not this run's steer.
    expect(
      stepInBarState({
        ...RUNNING,
        stepIns: [
          stepIn({ activityRecordId: 'rec-0' }),
          stepIn({ id: 'c', mode: 'copy', outcome: 'open' }),
        ],
      }),
    ).toEqual({ kind: 'offer' });
  });

  it('is stopping while the step-in is pending', () => {
    const row = stepIn();
    expect(stepInBarState({ ...RUNNING, stepIns: [row] })).toEqual({
      kind: 'stopping',
      stepIn: row,
    });
  });

  it('waits while stopped and the change request is not parked on it; parked once it is (or paused)', () => {
    const row = stepIn({ outcome: 'stopped', stoppedAt: '2026-10-19T09:00:10.000Z' });
    const stopped = { ...RUNNING, recordStatus: 'stepped_in', stepIns: [row] };
    expect(stepInBarState({ ...stopped, crStatus: 'design_review' })).toEqual({
      kind: 'waiting',
      stepIn: row,
    });
    expect(stepInBarState({ ...stopped, crStatus: 'stepped_in' })).toEqual({
      kind: 'parked',
      stepIn: row,
    });
    expect(stepInBarState({ ...stopped, crStatus: 'paused' })).toEqual({
      kind: 'parked',
      stepIn: row,
    });
  });

  it('is carrying on until a run claims the carry-on; then the run is just a run again', () => {
    const carried = stepIn({ outcome: 'carried_on' });
    expect(stepInBarState({ ...RUNNING, recordStatus: 'stepped_in', stepIns: [carried] })).toEqual({
      kind: 'carrying_on',
      stepIn: carried,
    });
    const claimed = stepIn({ outcome: 'carried_on', carryOnRecordId: 'rec-2' });
    expect(stepInBarState({ ...RUNNING, recordStatus: 'stepped_in', stepIns: [claimed] })).toEqual({
      kind: 'none',
    });
  });
});

describe('openCopiesOf', () => {
  it('lists the run’s open copies with a conversation, the person’s own when named', () => {
    const mine = stepIn({ id: 'c1', mode: 'copy', outcome: 'open' });
    const theirs = stepIn({ id: 'c2', mode: 'copy', outcome: 'open', requestedBy: 'bo' });
    const closed = stepIn({ id: 'c3', mode: 'copy', outcome: 'closed' });
    const steer = stepIn({ id: 's1', outcome: 'pending' });
    const rows = [mine, theirs, closed, steer];
    expect(openCopiesOf(rows, 'rec-1', null).map((r) => r.id)).toEqual(['c1', 'c2']);
    expect(openCopiesOf(rows, 'rec-1', 'ann').map((r) => r.id)).toEqual(['c1']);
    expect(openCopiesOf(rows, 'rec-9', null)).toEqual([]);
  });
});
