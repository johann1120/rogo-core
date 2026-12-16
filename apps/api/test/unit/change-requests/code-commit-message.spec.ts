// A change request's code commits say what changed, never which step made them
// (_plans/cr-lands-as-one-commit.md 1.4).
import { describe, expect, it } from 'vitest';

import {
  finalFixCommitMessage,
  phaseCommitMessage,
} from '../../../src/change-requests/core/domain/code-commit-message.js';

describe('phaseCommitMessage', () => {
  it('names the CR and the phase, then the plan’s description', () => {
    expect(
      phaseCommitMessage({
        crNumber: 12,
        phaseNumber: 2,
        phaseName: 'Refund API',
        description: 'Expose POST /refunds and its validation.',
      }),
    ).toBe('[CR-12] Phase 2: Refund API\n\nExpose POST /refunds and its validation.');
  });

  it('a description that only repeats the name, or none, leaves the subject alone', () => {
    const base = { crNumber: 3, phaseNumber: 1, phaseName: 'Storage' };
    expect(phaseCommitMessage({ ...base, description: 'Storage' })).toBe('[CR-3] Phase 1: Storage');
    expect(phaseCommitMessage({ ...base, description: null })).toBe('[CR-3] Phase 1: Storage');
  });

  it('never carries a step key', () => {
    const message = phaseCommitMessage({
      crNumber: 1,
      phaseNumber: 1,
      phaseName: 'One',
      description: 'Do it',
    });
    expect(message).not.toContain('(step ');
    expect(finalFixCommitMessage(1)).toBe('[CR-1] Final review fix');
  });
});
