import { describe, expect, it } from 'vitest';
import type { SessionSeat } from '../../../src/agent-execution/core/domain/session-anchor.js';
import { lookOnlyCopyPath } from '../../../src/change-requests/core/domain/worktree-layout.js';
import {
  earlierRoundsOf,
  keptCopyIdOf,
} from '../../../src/change-requests/infrastructure/agents/execution/round-sessions.js';

const SEAT: SessionSeat = {
  changeRequestId: 'cr-1',
  stepId: 'phases--P1--code_review_l2',
  phaseId: 'P1',
  cycle: 3,
  activityType: 'code_review_l2',
  member: null,
};

describe('the earlier rounds of a seat', () => {
  it('are the same seat at each lower round, newest first; none in round 1', () => {
    expect(earlierRoundsOf(SEAT)).toEqual([
      { ...SEAT, cycle: 2 },
      { ...SEAT, cycle: 1 },
    ]);
    expect(earlierRoundsOf({ ...SEAT, cycle: 1 })).toEqual([]);
    expect(earlierRoundsOf({ ...SEAT, cycle: null })).toEqual([]);
  });
});

describe('the copy a look-only role keeps', () => {
  it('has one id for every round of the seat, and a path the layout accepts', () => {
    const id = keptCopyIdOf(SEAT);
    expect(keptCopyIdOf({ ...SEAT, cycle: 1 })).toBe(id);
    expect(lookOnlyCopyPath('/src', 'acme/app', 'CR-1-x', id)).toContain(id);
  });

  it('differs by change request, gate, phase, reviewer, panel member and run', () => {
    const ids = [
      SEAT,
      { ...SEAT, changeRequestId: 'cr-2' },
      { ...SEAT, stepId: 'plan--plan_review_l2' },
      { ...SEAT, stepId: 'phases--P2--code_review_l2' },
      { ...SEAT, stepId: 'phases--P1--code_review_l3' },
      { ...SEAT, stepId: 'phases--P1--code_review_l2~m2' },
      { ...SEAT, run: 2 },
    ].map((seat) => keptCopyIdOf(seat));
    expect(new Set(ids).size).toBe(ids.length);
  });
});
