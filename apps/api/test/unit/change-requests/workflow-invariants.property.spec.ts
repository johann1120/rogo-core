// J2 — property/metamorphic tests of the CR state machine with fast-check.
// Rather than re-implement the Temporal interpreter (whose behaviour J1 exercises
// for real via TestWorkflowEnvironment), this fuzzes the two PURE specifications
// the interpreter must honour: the legal-transition graph (`CR_TRANSITIONS`) and
// the J4 invariant predicates. Thousands of random *legal* runs must satisfy the
// invariants; deliberate corruptions must be caught. Runs in the fakes-only
// `pnpm check` — no infra.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  CR_TRANSITIONS,
  isValidTransition,
} from '../../../src/change-requests/core/domain/cr-transitions.js';
import type {
  CrStatus,
  WorkflowEventType,
} from '../../../src/change-requests/core/domain/workflow.js';
import {
  type CrEventFacts,
  checkCrInvariants,
  eventDerivedStatus,
} from '../../../src/platform/core/domain/invariants.js';

const TERMINAL_STATUSES = new Set<CrStatus>(['completed', 'failed', 'cancelled']);
const TERMINAL_EVENT = new Map<string, WorkflowEventType>([
  ['completed', 'cr.workflow.completed'],
  ['failed', 'cr.workflow.failed'],
  ['cancelled', 'cr.workflow.cancelled'],
]);

const ALL_STATUSES: CrStatus[] = [...new Set(CR_TRANSITIONS.flatMap((t) => [t.from, t.to]))];
const NON_TERMINAL = ALL_STATUSES.filter((s) => !TERMINAL_STATUSES.has(s));

// Walk the legal transition graph from `draft`, choosing an outgoing edge by each
// number in `choices`. Stops at a terminal state or when choices run out — so the
// trajectory is legal and continuous BY CONSTRUCTION.
function walk(choices: number[]): { from: CrStatus; to: CrStatus }[] {
  let cur: CrStatus = 'draft';
  const edges: { from: CrStatus; to: CrStatus }[] = [];
  for (const c of choices) {
    const outs = CR_TRANSITIONS.filter((t) => t.from === cur);
    if (outs.length === 0) break;
    const edge = outs[c % outs.length];
    if (!edge) break;
    edges.push({ from: edge.from, to: edge.to });
    cur = edge.to;
    if (TERMINAL_STATUSES.has(cur)) break;
  }
  return edges;
}

// Build the event log a legal walk would emit: a state-change per edge, a blocker
// opener whenever it enters `blocked`, and the matching terminal event at the end.
function eventsFor(edges: { from: CrStatus; to: CrStatus }[]): CrEventFacts[] {
  const events: CrEventFacts[] = [];
  for (const e of edges) {
    events.push({ type: 'cr.state.changed', data: { fromStatus: e.from, toStatus: e.to } });
    if (e.to === 'blocked') events.push({ type: 'cr.blocked', data: {} });
  }
  const final = edges.at(-1)?.to;
  if (final && TERMINAL_STATUSES.has(final)) {
    const t = TERMINAL_EVENT.get(final);
    if (t) events.push({ type: t, data: {} });
  }
  return events;
}

const choicesArb = fc.array(fc.nat(1000), { minLength: 0, maxLength: 40 });

describe('J2 — CR_TRANSITIONS graph properties', () => {
  it('isValidTransition ⟺ membership in the table', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_STATUSES),
        fc.constantFrom(...ALL_STATUSES),
        (from, to) => {
          const inTable = CR_TRANSITIONS.some((t) => t.from === from && t.to === to);
          expect(isValidTransition(from, to)).toBe(inTable);
        },
      ),
    );
  });

  it('every non-terminal state can reach both cancelled and failed', () => {
    for (const s of NON_TERMINAL) {
      expect(isValidTransition(s, 'cancelled')).toBe(true);
      expect(isValidTransition(s, 'failed')).toBe(true);
    }
  });

  // The one way out of a terminal status: a failed CR restarted into its next generation
  // (`recover_restart`, cr-diagnosis-finds-the-cause 4.2).
  it('no terminal state has an outgoing transition but a failed or cancelled CR restart', () => {
    for (const s of TERMINAL_STATUSES) {
      expect(
        CR_TRANSITIONS.some((t) => t.from === s && t.event !== 'recover_restart'),
        s,
      ).toBe(false);
    }
    expect(
      CR_TRANSITIONS.filter((t) => t.event === 'recover_restart').every(
        (t) => t.from === 'failed' || t.from === 'cancelled',
      ),
    ).toBe(true);
    expect(CR_TRANSITIONS.some((t) => t.from === 'completed')).toBe(false);
  });
});

describe('J2 — random legal runs satisfy the J4 invariants', () => {
  it('a legal walk never trips any invariant', () => {
    fc.assert(
      fc.property(choicesArb, (choices) => {
        const edges = walk(choices);
        const events = eventsFor(edges);
        const derived = eventDerivedStatus(events);
        const v = checkCrInvariants({
          changeRequestId: 'cr',
          events,
          // snapshot agrees with the event-derived status (parity holds)
          ...(derived === null ? {} : { snapshotStatus: derived }),
        });
        expect(v).toEqual([]);
      }),
    );
  });

  it('a completed run visited a legal, continuous status order ending in completed', () => {
    fc.assert(
      fc.property(choicesArb, (choices) => {
        const edges = walk(choices);
        if (edges.at(-1)?.to !== 'completed') return; // only assert on completing runs
        // continuity: each edge starts where the previous ended
        let prev: CrStatus | undefined;
        for (const e of edges) {
          if (prev !== undefined) expect(e.from).toBe(prev);
          prev = e.to;
        }
        expect(edges.at(0)?.from).toBe('draft');
      }),
    );
  });
});

describe('J2 — the invariants have teeth (corruptions are caught)', () => {
  it('an illegal edge appended to a legal walk is caught', () => {
    fc.assert(
      fc.property(choicesArb, (choices) => {
        const edges = walk(choices);
        const last = edges.at(-1);
        // append draft→completed (never legal) as a fresh state change
        const events = [
          ...eventsFor(edges),
          {
            type: 'cr.state.changed' as WorkflowEventType,
            data: { fromStatus: last?.to ?? 'draft', toStatus: 'draft' },
          },
          {
            type: 'cr.state.changed' as WorkflowEventType,
            data: { fromStatus: 'draft', toStatus: 'completed' },
          },
        ];
        const v = checkCrInvariants({ changeRequestId: 'cr', events });
        expect(v.some((x) => x.invariant === 'legal-transition')).toBe(true);
      }),
    );
  });

  it('a snapshot status that disagrees with the log is caught by status-parity', () => {
    fc.assert(
      fc.property(choicesArb, fc.constantFrom(...ALL_STATUSES), (choices, wrong) => {
        const events = eventsFor(walk(choices));
        const derived = eventDerivedStatus(events);
        fc.pre(derived !== null && derived !== wrong);
        const v = checkCrInvariants({ changeRequestId: 'cr', events, snapshotStatus: wrong });
        expect(v.some((x) => x.invariant === 'status-parity')).toBe(true);
      }),
    );
  });

  it('a duplicated terminal event is caught by single-terminal-event', () => {
    fc.assert(
      fc.property(choicesArb, (choices) => {
        const edges = walk(choices);
        const events = eventsFor(edges);
        const finalEdge = edges.at(-1);
        fc.pre(finalEdge !== undefined && TERMINAL_STATUSES.has(finalEdge.to));
        const dup = TERMINAL_EVENT.get(finalEdge.to); // finalEdge narrowed by fc.pre
        if (!dup) return;
        events.push({ type: dup, data: {} }); // second terminal event
        const v = checkCrInvariants({ changeRequestId: 'cr', events });
        expect(v.some((x) => x.invariant === 'single-terminal-event')).toBe(true);
      }),
    );
  });

  it('a CR left in blocked with no opener is caught by blocked-has-blocker', () => {
    // draft→…→blocked but strip the cr.blocked opener → outstanding == 0 while blocked
    const events: CrEventFacts[] = [
      { type: 'cr.state.changed', data: { fromStatus: 'design', toStatus: 'blocked' } },
    ];
    const v = checkCrInvariants({ changeRequestId: 'cr', events, snapshotStatus: 'blocked' });
    expect(v.some((x) => x.invariant === 'blocked-has-blocker')).toBe(true);
  });
});

describe('J2 — phase-count bound is monotone-safe', () => {
  it('completed ≤ total never fires; completed > total always fires', () => {
    fc.assert(
      fc.property(fc.nat(50), fc.nat(50), (a, b) => {
        const completed = Math.min(a, b);
        const total = Math.max(a, b);
        const ok = checkCrInvariants({ changeRequestId: 'cr', phases: { completed, total } });
        expect(ok).toEqual([]);
        if (completed < total) {
          const bad = checkCrInvariants({
            changeRequestId: 'cr',
            phases: { completed: total + 1, total },
          });
          expect(bad.some((x) => x.invariant === 'phase-count-bound')).toBe(true);
        }
      }),
    );
  });
});

const ticket = (stepKey: string, activityType = 'cr_reviewer') => ({ activityType, stepKey });

describe('J2 — blocked ⇒ pending tickets (Phase 9)', () => {
  const blockedOnHuman: CrEventFacts[] = [
    { type: 'cr.state.changed', data: { fromStatus: 'draft', toStatus: 'requirements' } },
    { type: 'cr.state.changed', data: { fromStatus: 'requirements', toStatus: 'design' } },
    { type: 'cr.state.changed', data: { fromStatus: 'design', toStatus: 'blocked' } },
    { type: 'cr.blocked', data: { blockKind: 'human', stepIndex: 2 } },
  ];
  const blockedOnError: CrEventFacts[] = [
    ...blockedOnHuman.slice(0, 3),
    { type: 'cr.blocked', data: { blockKind: 'error', stepIndex: 2 } },
  ];
  const running: CrEventFacts[] = blockedOnHuman.slice(0, 2);

  it('blocked on a person with one pending ticket for one step holds', () => {
    const v = checkCrInvariants({
      changeRequestId: 'cr',
      events: blockedOnHuman,
      pendingTickets: [ticket('s2/cycle-1')],
    });
    expect(v.filter((x) => x.invariant === 'blocked-pending-ticket')).toEqual([]);
  });

  it('a gate with several human validators has one ticket per validator, same step', () => {
    const v = checkCrInvariants({
      changeRequestId: 'cr',
      events: blockedOnHuman,
      pendingTickets: [ticket('s3/cycle-2', 'review_l1'), ticket('s3/cycle-2', 'review_l2')],
    });
    expect(v.filter((x) => x.invariant === 'blocked-pending-ticket')).toEqual([]);
  });

  it('blocked on a person with NO pending ticket is caught', () => {
    const v = checkCrInvariants({
      changeRequestId: 'cr',
      events: blockedOnHuman,
      pendingTickets: [],
    });
    expect(v.some((x) => x.invariant === 'blocked-pending-ticket')).toBe(true);
  });

  it('an error park has no ticket and that is fine', () => {
    const v = checkCrInvariants({
      changeRequestId: 'cr',
      events: blockedOnError,
      pendingTickets: [],
    });
    expect(v.filter((x) => x.invariant === 'blocked-pending-ticket')).toEqual([]);
  });

  it('pending tickets across two steps are caught (a redo must have cancelled the old one)', () => {
    const v = checkCrInvariants({
      changeRequestId: 'cr',
      events: blockedOnHuman,
      pendingTickets: [ticket('s2/cycle-1'), ticket('s5/cycle-1', 'developer')],
    });
    expect(v.some((x) => x.invariant === 'blocked-pending-ticket')).toBe(true);
  });

  it('a running (not blocked) CR with a pending ticket is caught', () => {
    fc.assert(
      fc.property(fc.array(fc.string({ minLength: 1 }), { minLength: 1, maxLength: 3 }), (keys) => {
        const v = checkCrInvariants({
          changeRequestId: 'cr',
          events: running,
          pendingTickets: keys.map((k) => ticket(`${k}/cycle-1`)),
        });
        expect(v.some((x) => x.invariant === 'blocked-pending-ticket')).toBe(true);
      }),
    );
  });

  it('the predicate is skipped when no tickets are supplied', () => {
    const v = checkCrInvariants({ changeRequestId: 'cr', events: blockedOnHuman });
    expect(v.filter((x) => x.invariant === 'blocked-pending-ticket')).toEqual([]);
  });
});
