// J4 — the pure invariant predicate set, unit-tested with no DB. What a legal run passes (every
// predicate, over random legal walks) and the phase-count bound are
// workflow-invariants.property.spec.ts's; here, each predicate's flags and edges.

import { describe, expect, it } from 'vitest';
import type { WorkflowEventType } from '../../../src/change-requests/core/domain/workflow.js';
import {
  type CrEventFacts,
  checkBlockedHasBlocker,
  checkCrInvariants,
  checkLegalTransitions,
  checkSingleTerminalEvent,
  checkStatusParity,
  checkTerminalParity,
  checkTransitionContinuity,
  eventDerivedStatus,
} from '../../../src/platform/core/domain/invariants.js';

const CR = 'cr-1';

function stateChanged(from: string, to: string): CrEventFacts {
  return { type: 'cr.state.changed', data: { fromStatus: from, toStatus: to } };
}
function ev(type: WorkflowEventType, data: Record<string, unknown> = {}): CrEventFacts {
  return { type, data };
}

// A legal happy-path trajectory (from CR_TRANSITIONS) reused across tests.
const HAPPY: CrEventFacts[] = [
  stateChanged('draft', 'requirements'),
  stateChanged('requirements', 'design'),
  stateChanged('design', 'design_review'),
  stateChanged('design_review', 'planning'),
  stateChanged('planning', 'plan_review'),
  stateChanged('plan_review', 'implementation'),
  stateChanged('implementation', 'final_review'),
  stateChanged('final_review', 'completed'),
];

describe('eventDerivedStatus', () => {
  it('returns the last toStatus', () => {
    expect(eventDerivedStatus(HAPPY)).toBe('completed');
  });
  it('returns null when the log declares no status', () => {
    expect(eventDerivedStatus([ev('cr.activity.started')])).toBeNull();
  });
});

describe('checkLegalTransitions', () => {
  it('flags an illegal edge', () => {
    const v = checkLegalTransitions(CR, [stateChanged('draft', 'completed')]);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({
      invariant: 'legal-transition',
      detail: { from: 'draft', to: 'completed' },
    });
  });
  it('ignores non-state events', () => {
    expect(
      checkLegalTransitions(CR, [ev('cr.activity.completed'), ev('cr.human.requested')]),
    ).toEqual([]);
  });
});

describe('checkTransitionContinuity', () => {
  it('flags a gap where the next edge does not start where the last left off', () => {
    const events = [stateChanged('draft', 'requirements'), stateChanged('design', 'design_review')];
    const v = checkTransitionContinuity(CR, events);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({
      invariant: 'transition-continuity',
      detail: { prevTo: 'requirements', nextFrom: 'design' },
    });
  });
});

describe('checkSingleTerminalEvent', () => {
  it('flags two terminal events', () => {
    const events = [ev('cr.workflow.completed'), ev('cr.workflow.failed')];
    const v = checkSingleTerminalEvent(CR, events);
    expect(v).toHaveLength(1);
    expect(v[0]?.invariant).toBe('single-terminal-event');
    expect(v[0]?.detail?.['terminals']).toEqual(['cr.workflow.completed', 'cr.workflow.failed']);
  });
});

describe('checkStatusParity', () => {
  it('passes when snapshot matches the event-derived status', () => {
    expect(checkStatusParity(CR, HAPPY, 'completed')).toEqual([]);
  });
  it('flags a divergence (the incident class)', () => {
    const stale = [stateChanged('draft', 'requirements'), stateChanged('requirements', 'design')];
    const v = checkStatusParity(CR, stale, 'implementation');
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({
      invariant: 'status-parity',
      detail: { snapshotStatus: 'implementation', eventDerivedStatus: 'design' },
    });
  });
  it('is skipped when the log declares no status', () => {
    expect(checkStatusParity(CR, [ev('cr.activity.started')], 'design')).toEqual([]);
  });
});

describe('checkTerminalParity', () => {
  it('passes a terminal status with one matching terminal event', () => {
    expect(checkTerminalParity(CR, [...HAPPY, ev('cr.workflow.completed')], 'completed')).toEqual(
      [],
    );
  });
  it('flags a terminal status with no terminal event', () => {
    const v = checkTerminalParity(CR, HAPPY, 'completed');
    expect(v).toHaveLength(1);
    expect(v[0]?.invariant).toBe('terminal-parity');
  });
  it('flags a non-terminal status that has a terminal event', () => {
    const v = checkTerminalParity(CR, [ev('cr.workflow.completed')], 'implementation');
    expect(v).toHaveLength(1);
    expect(v[0]?.message).toContain('non-terminal status');
  });
  it('flags a status/terminal-event kind mismatch', () => {
    const v = checkTerminalParity(CR, [ev('cr.workflow.failed')], 'completed');
    expect(v).toHaveLength(1);
    expect(v[0]?.detail).toMatchObject({
      terminalEvent: 'cr.workflow.failed',
      impliedStatus: 'failed',
    });
  });
  it('passes a non-terminal status with no terminal event', () => {
    expect(checkTerminalParity(CR, HAPPY.slice(0, 4), 'planning')).toEqual([]);
  });
});

describe('checkBlockedHasBlocker', () => {
  it('passes a system block that is outstanding', () => {
    const events = [stateChanged('design', 'blocked'), ev('cr.blocked', { blockKind: 'system' })];
    expect(checkBlockedHasBlocker(CR, events)).toEqual([]);
  });

  it('passes a human block that is outstanding', () => {
    const events = [ev('cr.human.requested'), stateChanged('design_review', 'blocked')];
    expect(checkBlockedHasBlocker(CR, events)).toEqual([]);
  });

  it('passes a resolved block (opened then left blocked)', () => {
    const events = [
      stateChanged('design', 'blocked'),
      ev('cr.blocked'),
      stateChanged('blocked', 'design'),
    ];
    expect(checkBlockedHasBlocker(CR, events)).toEqual([]);
  });

  it('flags a CR blocked with no blocker (the wedge)', () => {
    const events = [stateChanged('design', 'blocked')];
    const v = checkBlockedHasBlocker(CR, events);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ invariant: 'blocked-has-blocker', detail: { outstanding: 0 } });
  });

  it('flags a non-blocked CR that still has an outstanding blocker', () => {
    // opened a block but ended up "implementation" without ever leaving blocked
    const events = [
      stateChanged('design', 'blocked'),
      ev('cr.blocked'),
      // buggy: jumped straight to implementation without a blocked→x edge
      stateChanged('implementation', 'final_review'),
    ];
    const v = checkBlockedHasBlocker(CR, events);
    expect(v).toHaveLength(1);
    expect(v[0]?.message).toContain('outstanding');
  });

  it('is skipped when the log declares no status', () => {
    expect(checkBlockedHasBlocker(CR, [ev('cr.blocked')])).toEqual([]);
  });

  it('balances a gate cycle that requests → resolves → re-requests a human block', () => {
    // A gate cycle can open several human blocks over its iterations. Each
    // request pairs with entering blocked; each resolution leaves blocked. The
    // net counter must track them 1:1 so a still-open final request is caught…
    const events = [
      ev('cr.human.requested'), // iteration 1
      stateChanged('design_review', 'blocked'),
      ev('cr.human.resolved'),
      stateChanged('blocked', 'design_review'),
      ev('cr.human.requested'), // iteration 2 — still outstanding
      stateChanged('design_review', 'blocked'),
    ];
    expect(checkBlockedHasBlocker(CR, events)).toEqual([]); // ends blocked, one open
  });

  it('…and clears when the last gate-cycle request is resolved', () => {
    const events = [
      ev('cr.human.requested'),
      stateChanged('design_review', 'blocked'),
      ev('cr.human.resolved'),
      stateChanged('blocked', 'design_review'),
      ev('cr.human.requested'),
      stateChanged('design_review', 'blocked'),
      ev('cr.human.resolved'),
      stateChanged('blocked', 'planning'), // both resolved → not blocked, none open
    ];
    expect(checkBlockedHasBlocker(CR, events)).toEqual([]);
  });
});

describe('checkCrInvariants (aggregator)', () => {
  it('runs only the predicates whose inputs are present', () => {
    // only phase counts provided — no events
    const v = checkCrInvariants({
      changeRequestId: CR,
      phases: { completed: 5, total: 3 },
    });
    expect(v.map((x) => x.invariant)).toEqual(['phase-count-bound']);
  });

  it('collects violations across multiple predicates at once', () => {
    const v = checkCrInvariants({
      changeRequestId: CR,
      events: [stateChanged('draft', 'completed')], // illegal edge; derived status completed
      snapshotStatus: 'implementation', // status-parity divergence
      phases: { completed: 5, total: 2 }, // phase bound
    });
    const kinds = new Set(v.map((x) => x.invariant));
    expect(kinds.has('legal-transition')).toBe(true);
    expect(kinds.has('status-parity')).toBe(true);
    expect(kinds.has('phase-count-bound')).toBe(true);
  });

  it('does not run status/terminal parity without a snapshot status', () => {
    const v = checkCrInvariants({ changeRequestId: CR, events: HAPPY });
    expect(v.every((x) => x.invariant !== 'status-parity')).toBe(true);
    expect(v.every((x) => x.invariant !== 'terminal-parity')).toBe(true);
  });
});
