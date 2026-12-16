// The signal watch (_plans/change-request-agent-interface.md, 5.2): events in, and a change
// request's cause before and after, to the one `cr.signal.*` an operator's bot is told. Pure: the
// consumer and the sweep (`signals.ts`) read the in-flight item, the change request's ending and
// the newest signal already written, and this decides; the signal outbox (5.3) stores what it
// returns under its cause key, unique, so a second source of the same cause writes nothing.
//
// The map (plan 5.2):
//
//   ticket_review | ticket_task | ticket_session | ticket_editor | ticket_ask | gate_parked |
//   session_capped | base_conflict                → cr.signal.needs_you
//   quiet | paused_long | stepped_in_long         → cr.signal.stuck
//   stepped_in                                    → none: the person who stepped in is there
//   step_failed, retryable                        → cr.signal.failed
//   step_failed, not retryable                    → cr.signal.needs_you (see below)
//   not_picked_up | cannot_replay                 → cr.signal.stranded
//   draft_ready | after_ended                     → cr.signal.ready
//   workflow failed | cancelled                   → cr.signal.ended, with the outcome
//   completed, with or without a PR               → cr.signal.finished, with the PR when there is one
//   state `held`                                  → none: the system status covers outages
//
// `step_failed`: the table names it "(retryable)". Retryable is read as `retry_step` may act on it
// alone — its attempt's failure class is `infrastructure` (`retryableFailure`, 3.2); the cap and
// the superseded check are the policy's, at the call. A failure of any other class, or of none, is
// still parked on a person's decision (`retry_step` asks the operator's approval), so it is
// `needs_you`, never silent.
//
// Identity: a cause's key is `facts.ts`'s (`<cr>:<kind>:<identity>`): the ticket, the gate, its
// phase and its round, the failed record and its attempt, the park's time, the quiet spell's start,
// the run (the caller reads the run and the gate's phase with `factsExtraOf`). A terminal transition's key
// is `<cr>:<outcome>:after=<the change request's newest signal before it, or ->`, so the same
// ending seen by its event and by the sweep is one signal, and a change request that ends again
// after a redo is signalled again.

import type {
  CrCauseKind,
  CrSignalOutcome,
  CrSignalType,
  FailureKind,
  InFlightChangeRequest,
  InFlightState,
} from '@rogo/api-schemas';

import type { CrSignalData, WorkflowEvent } from '../domain/workflow.js';
import { type CrSignalKind, type FactsExtra, factsOf, signalCauseOf } from './facts.js';

// ── events in ───────────────────────────────────────────────────────────────

// What a source event asks the watch to look at: the change request's cause now, or its ending.
export type SignalSource =
  | { kind: 'cause'; changeRequestId: string }
  | { kind: 'ending'; changeRequestId: string; ending: CrEnding };

export type CrEnding = 'completed' | 'failed' | 'cancelled';

// The events the watch reads (plan 5.1). `ticket.opened` is not a stream type: it arrives as a
// `cr.changed` with that reason, and names no ticket — the in-flight read does, the same one
// `cr.human.requested` (which does) leads to, so the two are one cause.
export const SOURCE_EVENT_TYPES = [
  'cr.human.requested',
  'cr.changed',
  'cr.blocked',
  'cr.state.changed',
  'cr.gate.max_cycles',
  'cr.workflow.completed',
  'cr.workflow.failed',
  'cr.workflow.cancelled',
] as const;

const ENDINGS: Readonly<Record<string, CrEnding>> = {
  'cr.workflow.completed': 'completed',
  'cr.workflow.failed': 'failed',
  'cr.workflow.cancelled': 'cancelled',
};

// The source an event is, or null for one the watch does not read — its own `cr.signal.*` among
// them, and every `cr.changed` but `ticket.opened`.
export function sourceOf(
  event: Pick<WorkflowEvent, 'type' | 'changeRequestId' | 'data'>,
): SignalSource | null {
  const changeRequestId = event.changeRequestId;
  if (changeRequestId === '') return null;
  const ending = ENDINGS[event.type];
  if (ending !== undefined) return { kind: 'ending', changeRequestId, ending };
  switch (event.type) {
    case 'cr.changed': {
      return event.data['reason'] === 'ticket.opened' ? { kind: 'cause', changeRequestId } : null;
    }
    case 'cr.state.changed': {
      return event.data['park'] == null ? null : { kind: 'cause', changeRequestId };
    }
    case 'cr.human.requested':
    case 'cr.blocked':
    case 'cr.gate.max_cycles': {
      return { kind: 'cause', changeRequestId };
    }
    default: {
      return null;
    }
  }
}

// ── signals out ─────────────────────────────────────────────────────────────

// The newest signal already written for the change request: its cause key and its id.
export interface SignalBefore {
  id: string;
  causeKey: string;
}

// An approval request pending on the change request, and its web page.
export interface PendingApproval {
  id: string;
  url: string;
}

// A signal to write: everything but its id, which the outbox mints.
export interface SignalDraft {
  type: CrSignalType;
  changeRequestId: string;
  customerId: string;
  causeKey: string;
  data: Omit<CrSignalData, 'signalId'>;
}

export interface CauseInput {
  customerId: string;
  item: InFlightChangeRequest;
  // What the cause's identity needs beyond the item (`factsExtraOf`): the run a stranded step
  // waits in, the parked gate's phase. Without it a restarted run's stranding keys like the last.
  extra?: FactsExtra;
  approval?: PendingApproval | null;
}

// The signal a change request's cause raises, or null: no cause, `held`, or the same cause as the
// newest signal already written.
export function watchCause(before: SignalBefore | null, input: CauseInput): SignalDraft | null {
  const { item, customerId } = input;
  const facts = factsOf(item, input.extra);
  const cause = signalCauseOf(facts);
  if (cause === null) return null;
  if (before?.causeKey === cause.key) return null;
  const signal = signalOfCause(cause.kind, cause.signal, failureKindOf(item));
  const approval = input.approval ?? null;
  return {
    type: `cr.signal.${signal}`,
    changeRequestId: item.id,
    customerId,
    causeKey: cause.key,
    data: {
      changeRequestId: item.id,
      customerId,
      state: facts.state,
      causeKind: cause.kind,
      causeKey: cause.key,
      suggestedTool: facts.nextAction.tool,
      approvalRequestId: approval?.id ?? null,
      approveUrl: approval?.url ?? null,
      outcome: null,
      prUrl: null,
    },
  };
}

export interface EndingInput {
  changeRequestId: string;
  customerId: string;
  ending: CrEnding;
  prUrl: string | null;
}

// The signal a change request's ending raises, or null when its newest signal is already this
// ending.
export function watchEnding(before: SignalBefore | null, input: EndingInput): SignalDraft | null {
  const base = `${input.changeRequestId}:${input.ending}`;
  if (before?.causeKey.startsWith(`${base}:`) === true) return null;
  const causeKey = `${base}:after=${before?.id ?? '-'}`;
  const finished = input.ending === 'completed';
  const outcome: CrSignalOutcome | null = input.ending === 'completed' ? null : input.ending;
  // An ending is not in flight: `done` is the state that says its run is over.
  const state: InFlightState = 'done';
  return {
    type: finished ? 'cr.signal.finished' : 'cr.signal.ended',
    changeRequestId: input.changeRequestId,
    customerId: input.customerId,
    causeKey,
    data: {
      changeRequestId: input.changeRequestId,
      customerId: input.customerId,
      state,
      causeKind: null,
      causeKey: null,
      suggestedTool: null,
      approvalRequestId: null,
      approveUrl: null,
      outcome,
      prUrl: finished ? input.prUrl : null,
    },
  };
}

// `step_failed` splits on whether `retry_step` may act alone (see the head of the file); every
// other kind is `facts.ts`'s.
export function signalOfCause(
  kind: CrCauseKind,
  signal: CrSignalKind,
  failureKind: FailureKind | null,
): CrSignalKind {
  if (kind !== 'step_failed') return signal;
  return failureKind === 'infrastructure' ? 'failed' : 'needs_you';
}

function failureKindOf(item: InFlightChangeRequest): FailureKind | null {
  const attention = item.attention;
  if (attention?.kind !== 'step_failed') return null;
  return attention.failedRecord?.failureClass?.kind ?? null;
}
