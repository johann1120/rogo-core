// J4 — invariants-as-monitors. ONE pure predicate set over the append-only
// event log (`event-log.ts`) + the snapshot read model (`snapshot.ts`),
// runnable in two modes from a single definition:
//   1. offline oracle — dev/J1/J2/e2e assert these hold and fail the run if not;
//   2. online monitor  — a scheduled consumer replays each CR's events and emits
//      a metric + correlationId-stamped log the instant one breaks. (deferred to
//      the production-hardening plan — this module is the shared definition.)
//
// NOTHING here does I/O: callers supply the event log + read-model facts. That
// keeps the predicates pure, unit-testable without a DB, and identical across
// both modes.

import { type CrState, isTerminalCrStatus } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { isValidTransition } from '../../../change-requests/core/domain/cr-transitions.js';
import { lastBlockKind } from '../../../change-requests/core/domain/park.js';
import type { CrStatus, WorkflowEventType } from '../../../change-requests/core/domain/workflow.js';
import { assertCrState, statusOf } from '../../../change-requests/core/state/index.js';

// A violation of one invariant, shaped for both a thrown test failure and a
// structured pino line. `invariant` is a stable id so a monitor can label a
// metric by it; `detail` carries the machine-readable evidence.
export interface InvariantViolation {
  invariant: string;
  changeRequestId: string | null;
  message: string;
  detail?: Record<string, unknown>;
}

// The minimal event shape the predicates need — a projection of both
// `EventLogRow` (eventType/eventData) and `WorkflowEvent` (type/data). Callers
// map their rows to this; the pure module never imports either concrete type.
// Events MUST be supplied in chronological (occurredAt-ascending) order.
// `occurredAt` (ISO) names an edge for a report-once monitor; optional because the pure
// predicates and their tests never need it.
export interface CrEventFacts {
  type: WorkflowEventType;
  data: Record<string, unknown>;
  occurredAt?: string;
}

const TERMINAL_EVENTS: ReadonlySet<WorkflowEventType> = new Set<WorkflowEventType>([
  'cr.workflow.completed',
  'cr.workflow.failed',
  'cr.workflow.cancelled',
]);

// Which terminal STATUS each terminal EVENT implies — used by terminal-parity to
// prove the read model and the log agree on *how* the CR ended, not just that it
// did. A Map (not a Record) so the by-key lookup takes no dynamic property access.
const TERMINAL_EVENT_STATUS = new Map<string, string>([
  ['cr.workflow.completed', 'completed'],
  ['cr.workflow.failed', 'failed'],
  ['cr.workflow.cancelled', 'cancelled'],
]);

// ── Event-log predicates ────────────────────────────────────────────────────

interface StateEdge {
  from: string;
  to: string;
  // Which edge this is, independent of its position in the log: its time when the caller gave
  // one, and the generation and sequence a projection event carries.
  identity: { occurredAt?: string; generation?: number; seq?: number };
}

function edgeIdentity(e: CrEventFacts): StateEdge['identity'] {
  const generation = e.data['generation'];
  const seq = e.data['seq'];
  return {
    ...(e.occurredAt !== undefined && { occurredAt: e.occurredAt }),
    ...(typeof generation === 'number' && { generation }),
    ...(typeof seq === 'number' && { seq }),
  };
}

function stateChanges(events: readonly CrEventFacts[]): StateEdge[] {
  const out: StateEdge[] = [];
  for (const e of events) {
    if (e.type !== 'cr.state.changed') continue;
    const from = e.data['fromStatus'];
    const to = e.data['toStatus'];
    if (typeof from === 'string' && typeof to === 'string')
      out.push({ from, to, identity: edgeIdentity(e) });
  }
  return out;
}

/** The status a chronological event log ends in, or null if it declares none. */
export function eventDerivedStatus(events: readonly CrEventFacts[]): string | null {
  const last = stateChanges(events).at(-1);
  return last ? last.to : null;
}

/** Every `cr.state.changed` edge must be a legal transition (`CR_TRANSITIONS`). */
export function checkLegalTransitions(
  changeRequestId: string,
  events: readonly CrEventFacts[],
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  for (const { from, to, identity } of stateChanges(events)) {
    if (from !== to && !isValidTransition(from as CrStatus, to as CrStatus)) {
      violations.push({
        invariant: 'legal-transition',
        changeRequestId,
        message: `illegal status transition ${from} → ${to}`,
        detail: { from, to, ...identity },
      });
    }
  }
  return violations;
}

// Two edges of different generations: a failed CR restarted (`recover_restart`) starts its next
// generation from a fresh checkpoint, so the edges either side of the boundary are not compared.
// Edges without a generation (legacy events) are compared as before.
function acrossGenerations(prev: StateEdge, cur: StateEdge): boolean {
  const a = prev.identity.generation;
  const b = cur.identity.generation;
  return a !== undefined && b !== undefined && a !== b;
}

/**
 * Consecutive transitions must chain: each edge's `from` == the prior edge's `to` — within one
 * generation; never across a generation boundary.
 */
export function checkTransitionContinuity(
  changeRequestId: string,
  events: readonly CrEventFacts[],
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  let prev: StateEdge | undefined;
  let index = 0;
  for (const cur of stateChanges(events)) {
    if (prev && cur.from !== prev.to && !acrossGenerations(prev, cur)) {
      violations.push({
        invariant: 'transition-continuity',
        changeRequestId,
        message: `transition gap: left ${prev.to} but next edge starts at ${cur.from}`,
        detail: { prevTo: prev.to, nextFrom: cur.from, index, ...cur.identity },
      });
    }
    prev = cur;
    index++;
  }
  return violations;
}

/** At most one terminal event may appear in a CR's log. */
export function checkSingleTerminalEvent(
  changeRequestId: string,
  events: readonly CrEventFacts[],
): InvariantViolation[] {
  const terminals = events.filter((e) => TERMINAL_EVENTS.has(e.type)).map((e) => e.type);
  if (terminals.length <= 1) return [];
  return [
    {
      invariant: 'single-terminal-event',
      changeRequestId,
      message: `CR emitted ${String(terminals.length)} terminal events`,
      detail: { terminals },
    },
  ];
}

/**
 * The snapshot status and the event log must agree on the *final* status —
 * encoding the original incident class (read model diverging from event truth)
 * as a standing invariant. Skipped when the log declares no status (nothing to
 * compare against).
 */
export function checkStatusParity(
  changeRequestId: string,
  events: readonly CrEventFacts[],
  snapshotStatus: string,
): InvariantViolation[] {
  const derived = eventDerivedStatus(events);
  if (derived === null || derived === snapshotStatus) return [];
  return [
    {
      invariant: 'status-parity',
      changeRequestId,
      message: `snapshot status "${snapshotStatus}" != event-derived status "${derived}"`,
      detail: { snapshotStatus, eventDerivedStatus: derived },
    },
  ];
}

/**
 * A terminal snapshot status implies exactly one matching terminal event, and a
 * non-terminal status implies none. Catches "UI says done, log says still
 * running" (and the reverse) plus a status/event-kind mismatch.
 */
export function checkTerminalParity(
  changeRequestId: string,
  events: readonly CrEventFacts[],
  snapshotStatus: string,
): InvariantViolation[] {
  const terminals = events.filter((e) => TERMINAL_EVENTS.has(e.type)).map((e) => e.type);
  const isTerminalStatus = isTerminalCrStatus(snapshotStatus);

  if (!isTerminalStatus) {
    if (terminals.length === 0) return [];
    return [
      {
        invariant: 'terminal-parity',
        changeRequestId,
        message: `non-terminal status "${snapshotStatus}" but log has a terminal event`,
        detail: { snapshotStatus, terminals },
      },
    ];
  }

  const only = terminals[0];
  if (terminals.length !== 1 || only === undefined) {
    return [
      {
        invariant: 'terminal-parity',
        changeRequestId,
        message: `terminal status "${snapshotStatus}" but ${String(terminals.length)} terminal events`,
        detail: { snapshotStatus, terminals },
      },
    ];
  }
  const impliedStatus = TERMINAL_EVENT_STATUS.get(only);
  if (impliedStatus !== snapshotStatus) {
    return [
      {
        invariant: 'terminal-parity',
        changeRequestId,
        message: `terminal status "${snapshotStatus}" but the terminal event was ${only}`,
        detail: { snapshotStatus, terminalEvent: only, impliedStatus },
      },
    ];
  }
  return [];
}

/**
 * A CR is `blocked` iff a blocker is outstanding. Both block kinds flip status to
 * `blocked` and back through `cr.state.changed`:
 *   opens  = cr.blocked (system) + cr.human.requested (human)
 *   closes = every cr.state.changed leaving `blocked` (system resume or human exit)
 * so outstanding = opens − closes must be > 0 exactly when the CR is `blocked`.
 * Skipped when the log declares no status.
 */
export function checkBlockedHasBlocker(
  changeRequestId: string,
  events: readonly CrEventFacts[],
): InvariantViolation[] {
  const derived = eventDerivedStatus(events);
  if (derived === null) return [];

  let opens = 0;
  let closes = 0;
  for (const e of events) {
    if (e.type === 'cr.blocked' || e.type === 'cr.human.requested') opens++;
    if (e.type === 'cr.state.changed' && e.data['fromStatus'] === 'blocked') closes++;
  }
  const outstanding = opens - closes;
  const isBlocked = derived === 'blocked';

  if (isBlocked && outstanding <= 0) {
    return [
      {
        invariant: 'blocked-has-blocker',
        changeRequestId,
        message: 'CR is blocked but no blocker is outstanding',
        detail: { opens, closes, outstanding },
      },
    ];
  }
  if (!isBlocked && outstanding > 0) {
    return [
      {
        invariant: 'blocked-has-blocker',
        changeRequestId,
        message: `CR is "${derived}" but ${String(outstanding)} blocker(s) still outstanding`,
        detail: { opens, closes, outstanding, status: derived },
      },
    ];
  }
  return [];
}

// ── Blocked ⇒ pending tickets (Phase 9) ────────────────────────────────────

// What the invariant needs to know about a pending ticket: which step folder
// it belongs to. `stepKey` is `<stepId>/cycle-<n>`; null only on legacy rows.
export interface PendingTicketFacts {
  id?: string;
  activityType: string;
  stepKey: string | null;
}

function stepIdOf(stepKey: string | null): string | null {
  if (stepKey === null) return null;
  const slash = stepKey.indexOf('/');
  return slash === -1 ? stepKey : stepKey.slice(0, slash);
}

/**
 * Blocked on a person ⇒ at least one pending ticket, and every pending ticket
 * belongs to ONE step (the current one — a gate with several human validators
 * has one ticket per validator). Not blocked ⇒ no pending ticket at all: a
 * redo or a terminal outcome cancels what it supersedes (`cancelOpenTicketsFn`),
 * and a resolved ticket is never re-used. Postgres enforces "one pending per
 * slot"; this is the cross-row half. Skipped when the log declares no status.
 */
export function checkBlockedPendingTickets(
  changeRequestId: string,
  events: readonly CrEventFacts[],
  pending: readonly PendingTicketFacts[],
): InvariantViolation[] {
  const derived = eventDerivedStatus(events);
  if (derived === null) return [];
  const isBlocked = derived === 'blocked';
  const onHuman = isBlocked && lastBlockKind(events) === 'human';
  const steps = new Set(pending.map((t) => stepIdOf(t.stepKey)));

  if (onHuman && pending.length === 0) {
    return [
      {
        invariant: 'blocked-pending-ticket',
        changeRequestId,
        message: 'CR is blocked on a person but no ticket is pending',
      },
    ];
  }
  if (pending.length > 0 && steps.size > 1) {
    return [
      {
        invariant: 'blocked-pending-ticket',
        changeRequestId,
        message: `pending tickets span ${String(steps.size)} steps — only the current step may wait`,
        detail: { steps: [...steps], activityTypes: pending.map((t) => t.activityType) },
      },
    ];
  }
  if (!isBlocked && pending.length > 0) {
    return [
      {
        invariant: 'blocked-pending-ticket',
        changeRequestId,
        message: `CR is "${derived}" but ${String(pending.length)} ticket(s) still pending`,
        detail: { status: derived, activityTypes: pending.map((t) => t.activityType) },
      },
    ];
  }
  return [];
}

// ── Snapshot predicate ──────────────────────────────────────────────────────

/** Completed phases never exceed total phases. */
export function checkPhaseCountBound(
  changeRequestId: string,
  counts: { completed: number; total: number },
): InvariantViolation[] {
  if (counts.completed <= counts.total) return [];
  return [
    {
      invariant: 'phase-count-bound',
      changeRequestId,
      message: `completedPhaseCount ${String(counts.completed)} > totalPhases ${String(counts.total)}`,
      detail: counts,
    },
  ];
}

// ── Aggregator ──────────────────────────────────────────────────────────────

// Everything known about one CR to check. Every field is optional: each
// predicate runs only when its inputs are present, so partial evidence still
// yields whatever checks it can support.
export interface CrInvariantInput {
  state?: CrState;
  expectedTicketIds?: readonly string[];
  changeRequestId: string;
  // Chronological (occurredAt-ascending) event log for this CR.
  events?: readonly CrEventFacts[];
  // The snapshot read model's authoritative status.
  snapshotStatus?: string;
  // Phase counts from the snapshot / workflow progress.
  phases?: { completed: number; total: number };
  // The CR's pending human/interactive tickets (Phase 9).
  pendingTickets?: readonly PendingTicketFacts[];
}

/**
 * Run every applicable predicate over one CR's evidence. Returns all violations
 * (empty === all invariants hold). Callers decide the mode: a test throws on a
 * non-empty result; a monitor logs + counts each entry.
 */
export function checkCrInvariants(input: CrInvariantInput): InvariantViolation[] {
  const { changeRequestId, events, snapshotStatus, phases, pendingTickets, state } = input;
  const violations: InvariantViolation[] = [];

  if (events) {
    violations.push(
      ...checkLegalTransitions(changeRequestId, events),
      ...checkTransitionContinuity(changeRequestId, events),
      ...checkSingleTerminalEvent(changeRequestId, events),
    );
    if (state === undefined) violations.push(...checkBlockedHasBlocker(changeRequestId, events));
    if (state === undefined && pendingTickets !== undefined) {
      violations.push(...checkBlockedPendingTickets(changeRequestId, events, pendingTickets));
    }
    if (state === undefined && snapshotStatus !== undefined) {
      violations.push(
        ...checkStatusParity(changeRequestId, events, snapshotStatus),
        ...checkTerminalParity(changeRequestId, events, snapshotStatus),
      );
    }
  }
  if (state !== undefined) violations.push(...checkProjectedState(input, state));
  if (phases) {
    violations.push(...checkPhaseCountBound(changeRequestId, phases));
  }
  return violations;
}

function checkProjectedState(input: CrInvariantInput, state: CrState): InvariantViolation[] {
  const { changeRequestId, snapshotStatus, pendingTickets } = input;
  const violations: InvariantViolation[] = [];
  try {
    assertCrState(state);
  } catch (error) {
    violations.push({
      invariant: 'cr-state',
      changeRequestId,
      message: errorMessage(error),
    });
  }
  if (input.expectedTicketIds !== undefined && pendingTickets !== undefined) {
    const expected = new Set(input.expectedTicketIds);
    const pending = new Set(
      pendingTickets.flatMap((ticket) => (ticket.id === undefined ? [] : [ticket.id])),
    );
    const missing = [...expected].filter((id) => !pending.has(id));
    const extra = [...pending].filter((id) => !expected.has(id));
    if (missing.length > 0 || extra.length > 0)
      violations.push({
        invariant: 'blocked-pending-ticket',
        changeRequestId,
        message: 'Pending tickets differ from the checkpoint wait',
        detail: { missing, extra, generation: state.generation, seq: state.seq },
      });
  }
  if (snapshotStatus !== undefined && snapshotStatus !== statusOf(state))
    violations.push({
      invariant: 'status-parity',
      changeRequestId,
      message: `compatibility status ${snapshotStatus} differs from checkpoint ${statusOf(state)}`,
      detail: { generation: state.generation, seq: state.seq },
    });
  return violations;
}
