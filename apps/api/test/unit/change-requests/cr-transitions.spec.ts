import { describe, expect, it } from 'vitest';

import { isValidTransition } from '../../../src/change-requests/core/domain/cr-transitions.js';

describe('CR_TRANSITIONS', () => {
  it('contains the happy path: draft → … → completed', () => {
    const path: [string, string][] = [
      ['draft', 'requirements'],
      ['requirements', 'design'],
      ['design', 'design_review'],
      ['design_review', 'planning'],
      ['planning', 'plan_review'],
      ['plan_review', 'implementation'],
      ['implementation', 'final_review'],
      ['final_review', 'completed'],
    ];
    for (const [from, to] of path) {
      expect(isValidTransition(from as never, to as never)).toBe(true);
    }
  });

  it('refuses design → planning — a design always runs and is always reviewed (req §9)', () => {
    // There is no skip route: the triage picks the LEVEL of design, never
    // whether one happens, so the only way out of design is through
    // design_review. A direct jump to planning would mean the workflow wired
    // the wrong step.
    expect(isValidTransition('design', 'planning')).toBe(false);
  });

  it('rejects nonsense transitions', () => {
    expect(isValidTransition('draft', 'design')).toBe(false);
    expect(isValidTransition('draft', 'completed')).toBe(false);
    expect(isValidTransition('completed', 'requirements')).toBe(false);
  });

  // 04-join-any-session: a step-in is a status of its own, never a park.
  it('steps in from every pipeline status and requirements, and carries on back to each', () => {
    const steppable = [
      'requirements',
      'design',
      'design_review',
      'planning',
      'plan_review',
      'implementation',
      'final_review',
    ] as const;
    for (const status of steppable) {
      expect(isValidTransition(status, 'stepped_in'), status).toBe(true);
      expect(isValidTransition('stepped_in', status), status).toBe(true);
    }
    for (const to of ['paused', 'cancelled', 'failed'] as const) {
      expect(isValidTransition('stepped_in', to), to).toBe(true);
    }
    expect(isValidTransition('paused', 'stepped_in')).toBe(true);
  });

  it('has no edge between stepped_in and blocked, and none out of draft or a terminal status', () => {
    expect(isValidTransition('stepped_in', 'blocked')).toBe(false);
    expect(isValidTransition('blocked', 'stepped_in')).toBe(false);
    expect(isValidTransition('draft', 'stepped_in')).toBe(false);
    expect(isValidTransition('stepped_in', 'completed')).toBe(false);
    expect(isValidTransition('completed', 'stepped_in')).toBe(false);
  });
});
