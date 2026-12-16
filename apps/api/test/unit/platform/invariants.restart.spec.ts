// cr-diagnosis-finds-the-cause 4.2 — a failed CR's restart (`redoFrom`, `recover_restart`) goes
// into its next generation at its first step or at a redo's step: `failed → <any step status>` is
// legal, and continuity never compares edges across a generation boundary.

import { describe, expect, it } from 'vitest';

import {
  CR_TRANSITIONS,
  isValidTransition,
} from '../../../src/change-requests/core/domain/cr-transitions.js';
import type { CrStatus } from '../../../src/change-requests/core/domain/workflow.js';
import {
  type CrEventFacts,
  checkCrInvariants,
  checkLegalTransitions,
  checkTransitionContinuity,
} from '../../../src/platform/core/domain/invariants.js';

const CR = 'cr-restart';
const STEP_STATUSES: CrStatus[] = [
  'requirements',
  'design',
  'design_review',
  'planning',
  'plan_review',
  'implementation',
  'final_review',
];

function edge(from: string, to: string, generation: number, seq: number): CrEventFacts {
  return {
    type: 'cr.state.changed',
    data: { fromStatus: from, toStatus: to, generation, seq },
    occurredAt: new Date(Date.UTC(2026, 9, 27, 0, generation, seq)).toISOString(),
  };
}

// Generation 1: through to implementation, then failed.
const FIRST_RUN: CrEventFacts[] = [
  edge('draft', 'requirements', 1, 1),
  edge('requirements', 'design', 1, 2),
  edge('design', 'design_review', 1, 3),
  edge('design_review', 'planning', 1, 4),
  edge('planning', 'plan_review', 1, 5),
  edge('plan_review', 'implementation', 1, 6),
  edge('implementation', 'failed', 1, 7),
  { type: 'cr.workflow.failed', data: { generation: 1 } },
];

describe('CR_TRANSITIONS — a failed CR restarted (4.2)', () => {
  it('allows failed → every step status, on recover_restart', () => {
    for (const to of STEP_STATUSES) {
      expect(isValidTransition('failed', to), to).toBe(true);
      expect(
        CR_TRANSITIONS.some(
          (t) => t.from === 'failed' && t.to === to && t.event === 'recover_restart',
        ),
        to,
      ).toBe(true);
    }
  });

  it.each([
    'failed',
    'cancelled',
  ] as const)('allows nothing else out of %s, and nothing out of completed', (ended) => {
    const out = CR_TRANSITIONS.filter((t) => t.from === ended).map((t) => t.to);
    expect(new Set(out)).toEqual(new Set(STEP_STATUSES));
    expect(out).toHaveLength(STEP_STATUSES.length);
    expect(
      CR_TRANSITIONS.filter((t) => t.from === ended).every((t) => t.event === 'recover_restart'),
    ).toBe(true);
    for (const to of [
      'draft',
      'blocked',
      'paused',
      'stepped_in',
      'completed',
      'failed',
      'cancelled',
    ] as const)
      if (to !== ended) expect(isValidTransition(ended, to), to).toBe(false);
    expect(CR_TRANSITIONS.some((t) => t.from === 'completed')).toBe(false);
  });
});

// The edges a redo makes (_plans/one-redo-always-available.md): from any step status back to any
// earlier one (requirements included), from a parked or paused CR into any step status, and from a
// cancelled one into its next generation.
describe('CR_TRANSITIONS — a redo', () => {
  it('allows every step status back to every earlier one, requirements included', () => {
    for (const [i, from] of STEP_STATUSES.entries()) {
      for (const to of STEP_STATUSES.slice(0, i))
        expect(isValidTransition(from, to), `${from}→${to}`).toBe(true);
    }
  });

  it.each([
    'blocked',
    'paused',
    'stepped_in',
    'cancelled',
  ] as const)('allows %s into every step status', (from) => {
    for (const to of STEP_STATUSES) expect(isValidTransition(from, to), to).toBe(true);
  });

  it('a CR redone after a cancel, and a running one redone back to requirements, pass', () => {
    const events = [
      edge('draft', 'requirements', 1, 1),
      edge('requirements', 'design', 1, 2),
      edge('design', 'design_review', 1, 3),
      edge('design_review', 'cancelled', 1, 4),
      edge('cancelled', 'design', 2, 0),
      edge('design', 'design_review', 2, 1),
      edge('design_review', 'requirements', 3, 0),
      edge('requirements', 'design', 3, 1),
    ];
    expect(checkCrInvariants({ changeRequestId: CR, events })).toEqual([]);
  });
});

describe('invariants over a restarted CR (4.2)', () => {
  it('a CR restarted from design passes', () => {
    const events = [
      ...FIRST_RUN,
      edge('failed', 'design', 2, 0),
      edge('design', 'design_review', 2, 1),
      edge('design_review', 'planning', 2, 2),
    ];
    expect(checkCrInvariants({ changeRequestId: CR, events })).toEqual([]);
  });

  it('a CR restarted from a later step (a redo of it, `request.from`) passes', () => {
    const events = [
      ...FIRST_RUN,
      edge('failed', 'implementation', 2, 0),
      edge('implementation', 'final_review', 2, 1),
    ];
    expect(checkCrInvariants({ changeRequestId: CR, events })).toEqual([]);
  });

  it('a CR restarted twice passes', () => {
    const events = [
      ...FIRST_RUN,
      edge('failed', 'planning', 2, 0),
      edge('planning', 'failed', 2, 1),
      edge('failed', 'final_review', 3, 0),
    ];
    expect(checkLegalTransitions(CR, events)).toEqual([]);
    expect(checkTransitionContinuity(CR, events)).toEqual([]);
  });

  it('continuity does not compare edges across a generation boundary', () => {
    // Generation 2 begins from its own checkpoint; its first edge need not start where
    // generation 1's last edge left off.
    const events = [edge('requirements', 'design', 1, 2), edge('failed', 'planning', 2, 0)];
    expect(checkTransitionContinuity(CR, events)).toEqual([]);
  });

  it('continuity still flags a gap inside one generation, naming the edge', () => {
    const events = [
      ...FIRST_RUN,
      edge('failed', 'design', 2, 0),
      edge('planning', 'plan_review', 2, 1),
    ];
    const v = checkTransitionContinuity(CR, events);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({
      invariant: 'transition-continuity',
      detail: { prevTo: 'design', nextFrom: 'planning', generation: 2, seq: 1 },
    });
  });

  it('an illegal edge after a restart is still flagged, naming the edge', () => {
    const late = edge('design', 'completed', 2, 1);
    const events = [...FIRST_RUN, edge('failed', 'design', 2, 0), late];
    expect(checkLegalTransitions(CR, events)).toEqual([
      expect.objectContaining({
        invariant: 'legal-transition',
        detail: {
          from: 'design',
          to: 'completed',
          generation: 2,
          seq: 1,
          occurredAt: late.occurredAt,
        },
      }),
    ]);
  });
});
