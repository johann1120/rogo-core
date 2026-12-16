// Typed domain errors used by the activity executor and Phase 5 workflow
// engine. Kept here (not in infrastructure/) so tests can match on
// `instanceof` without importing adapters.
//
// The retry decision lives on the error, not in a list. A `DomainError` is a
// fact about the data — the CR is gone, the transition is illegal, no agent
// is assigned — and repeating the activity cannot change it. `withActivity`
// (temporal/activities/_correlation.ts) turns every `DomainError` into a
// non-retryable ApplicationFailure, so a new domain error is non-retryable
// by construction: extend `DomainError`, and no proxy's
// `nonRetryableErrorTypes` list needs to learn its name. Everything else
// that escapes an activity (a Redis blip, a lost worker, a git timeout) is
// retried without bound, which is why every system activity states and
// tests its repeat property (architecture-review Phase 5).

import type { TicketSlot } from '../../../agent-execution/core/domain/interactive-ticket.js';

export abstract class DomainError extends Error {
  readonly retryable = false as const;
}

export class UnknownActivityError extends DomainError {
  constructor(activityType: string) {
    super(`Unknown activity type: ${activityType}`);
    this.name = 'UnknownActivityError';
  }
}

export class NoAgentAssignedError extends DomainError {
  constructor(activityType: string, repositoryId: string) {
    super(`No agent assigned for activity '${activityType}' in repo ${repositoryId}`);
    this.name = 'NoAgentAssignedError';
  }
}

// The assigned agent is the wrong KIND for the activity: a model or a person
// on a system activity, or the system agent on one a model works
// (`core/assignments/runs-on.ts`). Raised before the agent starts, so a stale
// assignment row never quietly runs a model where code was meant to run.
export class AgentCannotWorkActivityError extends DomainError {
  constructor(
    public readonly activityType: string,
    detail: string,
  ) {
    super(detail);
    this.name = 'AgentCannotWorkActivityError';
  }
}

// A review level demanded an independence the assignment cannot provide
// (review-levels Phase 4). Loud on purpose: degrading to a weaker reviewer
// would label the change with a review it never got.
export class IndependenceViolationError extends DomainError {
  constructor(
    public readonly activityType: string,
    public readonly requirement: 'agent' | 'family',
    detail: string,
  ) {
    super(`Independence (${requirement}) not satisfied for '${activityType}': ${detail}`);
    this.name = 'IndependenceViolationError';
  }
}

export class ChangeRequestNotFoundError extends DomainError {
  constructor(id: string) {
    super(`ChangeRequest ${id} not found`);
    this.name = 'ChangeRequestNotFoundError';
  }
}

// An event for a change request that no longer exists cannot be archived:
// `event_log.change_request_id` is a foreign key. The archiver drops it.
export class EventLogOrphanError extends DomainError {
  constructor(public readonly changeRequestId: string) {
    super(`event_log: change request ${changeRequestId} no longer exists`);
    this.name = 'EventLogOrphanError';
  }
}

export class InvalidStateTransitionError extends DomainError {
  constructor(
    public readonly from: string,
    public readonly to: string,
  ) {
    super(`Invalid CR transition: ${from} → ${to}`);
    this.name = 'InvalidStateTransitionError';
  }
}

export class InvalidPhaseTransitionError extends DomainError {
  constructor(
    public readonly from: string,
    public readonly to: string,
  ) {
    super(`Invalid phase transition: ${from} → ${to}`);
    this.name = 'InvalidPhaseTransitionError';
  }
}

export class WorkflowAlreadyStartedError extends Error {
  constructor(workflowId: string) {
    super(`Workflow ${workflowId} already started`);
    this.name = 'WorkflowAlreadyStartedError';
  }
}

// Start is claimed once (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a): a draft
// someone else started first, or whose workflow Temporal already runs.
export class AlreadyStartedError extends Error {
  constructor(readonly changeRequestId: string) {
    super(`CR ${changeRequestId} has been started already`);
    this.name = 'AlreadyStartedError';
  }
}

export class CrNotStartableError extends Error {
  constructor(id: string, currentStatus: string) {
    super(`CR ${id} is in status '${currentStatus}' — must be 'draft' to start`);
    this.name = 'CrNotStartableError';
  }
}

// A CR is made from an intake result and starts at design (stage 2, chunk
// 4c). One with no `request_intake` record that succeeded cannot start.
export class NoIntakeResultError extends Error {
  constructor(id: string) {
    super(
      `CR ${id} has no intake result — a change request is made from one, by change request intake`,
    );
    this.name = 'NoIntakeResultError';
  }
}

// Phase 10 — pause/resume/cancel guard. Thrown (→ 409) when a CR can't accept
// a control signal: it never started (`not-started`) or it is already in a
// terminal status (completed/failed/cancelled).
export class CrNotControllableError extends Error {
  constructor(id: string, reason: string, options?: ErrorOptions) {
    super(`CR ${id} cannot be controlled: ${reason}`, options);
    this.name = 'CrNotControllableError';
  }
}

export class PhaseNotFoundError extends DomainError {
  constructor(id: string) {
    super(`ImplementationPhase ${id} not found`);
    this.name = 'PhaseNotFoundError';
  }
}

export class EventReplayWindowError extends Error {
  constructor(maxAgeHours: number) {
    super(`'since' must be within the last ${String(maxAgeHours)}h`);
    this.name = 'EventReplayWindowError';
  }
}

// Phase 9 — interactive-ticket errors. 404/409/404 respectively (P9-D5).
export class InteractiveTicketNotFoundError extends Error {
  constructor(id: string) {
    super(`InteractiveTicket ${id} not found`);
    this.name = 'InteractiveTicketNotFoundError';
  }
}

// A slot (cr, phase, activityType, stepKey) already has a PENDING ticket —
// the partial unique index says so in Postgres, the fake says so in memory.
// The human-loop activity looks the slot up before creating, so hitting this
// means two announces raced; the retry finds the existing ticket.
export class TicketSlotOccupiedError extends DomainError {
  constructor(readonly slot: TicketSlot) {
    super(
      `slot ${slot.changeRequestId}/${slot.phaseId ?? '-'}/${slot.activityType}/${slot.stepKey} already has a pending ticket`,
    );
    this.name = 'TicketSlotOccupiedError';
  }
}

export class TicketAlreadyResolvedError extends Error {
  constructor(id: string, status: string) {
    super(`InteractiveTicket ${id} is '${status}' — only a 'pending' ticket can be resolved`);
    this.name = 'TicketAlreadyResolvedError';
  }
}

export class NoOpenTicketError extends Error {
  constructor(changeRequestId: string) {
    super(`No open interactive ticket for change request ${changeRequestId}`);
    this.name = 'NoOpenTicketError';
  }
}

// system-processing-status Phase 4 — new work refused because a BLOCKING
// readiness check failed. It quotes the check IDS, not their titles: the id is
// the stable name the status endpoint, the banner and the logs all use, so an
// operator (or an agent) can look up exactly the thing that is wrong.
//
// Deliberately NOT a `DomainError`. A DomainError is a fact about the data and
// is non-retryable by construction; this is a fact about the SYSTEM, and it
// stops being true the moment the operator fixes it. In the api it answers 503;
// in a worker activity it is retried without bound, so a change request that
// meets a `down` system waits rather than failing — in-flight work is never
// halted, only held.
export class SystemDownError extends Error {
  readonly statusCode = 503;
  readonly code = 'SYSTEM_DOWN';
  readonly retriable = true;
  readonly remediation =
    'Open the status endpoint (GET /api/system-status) — every failed check names what is wrong and where to fix it.';
  readonly details: { failedChecks: readonly string[] };

  constructor(failedChecks: readonly string[]) {
    super(
      `This system cannot start new work: ${failedChecks.join(', ')} ${failedChecks.length === 1 ? 'is' : 'are'} failing.`,
    );
    this.name = 'SystemDownError';
    this.details = { failedChecks };
  }
}
