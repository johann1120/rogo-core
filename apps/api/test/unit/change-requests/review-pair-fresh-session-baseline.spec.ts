import { describe, expect, it } from 'vitest';

import {
  decideResume,
  type SessionSeat,
  seatSessionKey,
} from '../../../src/agent-execution/core/domain/session-anchor.js';
import { reviewersOf } from '../../../src/change-requests/core/doer-reviewer/level.js';
import { LEVELS } from '../../../src/change-requests/core/levels/levels.js';

const CR = '0c0c0c0c-0000-4000-8000-0000000000aa';

function seat(activityType: string, cycle: number): SessionSeat {
  return {
    changeRequestId: CR,
    stepId: `gate--${activityType}`,
    phaseId: null,
    cycle,
    activityType,
    member: null,
  };
}

const TUPLE = { agentId: 'agent', harness: 'claude_code', model: 'model', cwd: '/w' };

const ROLES = LEVELS.flatMap((level) => [
  { level: level.id, role: 'doer', activityType: level.doer },
  ...reviewersOf(level).map((activityType) => ({
    level: level.id,
    role: 'reviewer',
    activityType,
  })),
]);

describe('a later round of a review pair', () => {
  it('covers every declared pair', () => {
    expect(ROLES.length).toBeGreaterThanOrEqual(LEVELS.length * 2);
  });

  it.each(ROLES)('$level $role $activityType sits on a new session key', ({ activityType }) => {
    const keys = [1, 2, 3].map((cycle) => seatSessionKey(seat(activityType, cycle)));
    expect(new Set(keys).size).toBe(3);
  });

  it.each(ROLES)('$level $role $activityType never resumes a delivered session', () => {
    const decision = decideResume(
      {
        providerSessionId: 'provider-session',
        endReason: 'delivered',
        tuple: { ...TUPLE, lookOnly: false },
      },
      { ...TUPLE, lookOnly: false },
      true,
    );
    expect(decision).toEqual({ resume: false, reason: 'not_resumable' });
  });
});
