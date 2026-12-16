import { crStateInputSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { validateInputShape } from '../../../src/change-requests/infrastructure/temporal/workflows/state-updates.js';

const base = {
  id: 'input-1',
  source: { kind: 'control', id: 'source-1' },
  generation: 0,
  parkId: null,
  position: { stepKey: null, cycle: 0, seq: 0 },
};

describe('the current CR input handler validates enum types before accepting an Update', () => {
  it.each([
    'approved',
    'rejected',
    'completed',
    'abandoned',
  ])('accepts the verdict string %s', (outcome) => {
    const input = { ...base, kind: 'verdict', activityType: 'cr_reviewer', outcome };
    expect(crStateInputSchema.safeParse(input).success).toBe(true);
    expect(() => {
      validateInputShape(input);
    }).not.toThrow();
  });

  it.each(['budget', 'max_turns', 'gate_defect'])('accepts the session cap string %s', (reason) => {
    const input = {
      ...base,
      kind: 'session_cap',
      activityType: 'developer',
      sessionId: 's1',
      reason,
    };
    expect(crStateInputSchema.safeParse(input).success).toBe(true);
    expect(() => {
      validateInputShape(input);
    }).not.toThrow();
  });

  it.each([
    'approved',
    'rejected',
    'completed',
    'abandoned',
  ])('rejects a verdict array that stringifies to %s', (outcome) => {
    const input = { ...base, kind: 'verdict', activityType: 'cr_reviewer', outcome: [outcome] };
    expect(crStateInputSchema.safeParse(input).success).toBe(false);
    expect(() => {
      validateInputShape(input);
    }).toThrow('invalid verdict');
  });

  it.each([
    'budget',
    'max_turns',
    'gate_defect',
  ])('rejects a session cap array that stringifies to %s', (reason) => {
    const input = {
      ...base,
      kind: 'session_cap',
      activityType: 'developer',
      sessionId: 's1',
      reason: [reason],
    };
    expect(crStateInputSchema.safeParse(input).success).toBe(false);
    expect(() => {
      validateInputShape(input);
    }).toThrow('invalid session cap');
  });
});
