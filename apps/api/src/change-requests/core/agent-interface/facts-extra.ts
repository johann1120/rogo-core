// What a cause's identity needs that the in-flight item does not carry (`FactsExtra`,
// _plans/change-request-agent-interface.md, 1.3 and 5.3): the workflow run a stranded step waits in
// (`not_picked_up`, `cannot_replay`) and the id of the phase a parked gate belongs to
// (`gate_parked`). Every caller that computes a cause key — the read tools and the signal watch —
// reads it here, so one cause has one key wherever it is computed: a change request restarted by
// `recover_cr` into a new run that strands again on the same step is a new cause, and a new
// signal.
//
// Only the items whose cause needs it are read for it, so a list over every change request in
// flight asks the workflow engine only about the stranded ones. `facts.ts` stays pure: the sources
// are the caller's.

import type { ActionOffer, InFlightChangeRequest, SubjectRef } from '@rogo/api-schemas';

import { getNextActions } from '../../../shared/core/next-actions/service.js';
import { getDispatcherPauses } from '../../../shared/core/ports/DispatcherPauses.port.js';
import { getWorkflowEngine } from '../../../shared/core/ports/WorkflowEngine.port.js';
import { workflowIdFor } from '../domain/workflow-id.js';
import { CHANGE_REQUEST_SUBJECT } from '../next-actions/change-request.js';
import { PARK_SUBJECT } from '../next-actions/park.js';
import { ASK_SUBJECT, TICKET_SUBJECT } from '../next-actions/ticket.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getPhaseService } from '../ports/PhaseService.port.js';
import type { FactsExtra } from './facts.js';

// The Dispatcher's pause subject (`dispatch/core/next-actions/finding.ts`), named by its type: a
// subject is addressed by type and id, never imported across domains.
const PAUSE_SUBJECT = 'pause';

export interface FactsExtraSources {
  // What the subject the item's cause waits on offers (_plans/next-actions.md 4.3, 5.2): its park,
  // its ticket or its ask (`subjectOfCause`); absent: none read.
  offersOf?: (subject: SubjectRef) => Promise<readonly ActionOffer[]>;
  // The run the change request's workflow is in now; null when it cannot be described.
  workflowRunId: (changeRequestId: string) => Promise<string | null>;
  // The id of the change request's phase of this number, of the phases not superseded; null when
  // there is none.
  phaseIdOf: (changeRequestId: string, phaseNumber: number) => Promise<string | null>;
  // A paused one: what the Dispatcher's own pause of it waits for (display numbers), or null when
  // the Dispatcher did not pause it (_plans/dispatcher-keeps-work-moving.md 5.3). Absent: every
  // pause reads as a person's.
  dispatcherPause?: (changeRequestId: string) => Promise<{ waitsFor: string[] } | null>;
}

// The extra the item's cause needs, and nothing for any other cause. A gate outside the build
// (no phase) has no phase id.
export async function factsExtraOf(
  item: InFlightChangeRequest,
  sources: FactsExtraSources,
): Promise<FactsExtra> {
  const own = await ownFactsExtraOf(item, sources);
  const subject = subjectOfCause(item);
  if (subject === null || sources.offersOf === undefined) return own;
  return { ...own, causeOffers: await sources.offersOf(subject) };
}

// The next-actions subject an item's cause waits on (_plans/next-actions.md 8.1): a ticket's or an
// ask's attention names its ticket; a parked change request's is its park; a paused one's is its
// pause (the Dispatcher's pause subject, which resumes any pause); every other attention — a draft,
// a quiet step, a stranded run, a merge conflict, a step-in — is the change request's own.
export function subjectOfCause(item: InFlightChangeRequest): SubjectRef | null {
  const attention = item.attention;
  switch (attention?.kind) {
    case undefined: {
      return null;
    }
    case 'ticket_review':
    case 'ticket_task':
    case 'ticket_session':
    case 'ticket_editor': {
      return { type: TICKET_SUBJECT, id: attention.ticketId };
    }
    case 'ticket_ask': {
      return { type: ASK_SUBJECT, id: attention.ticketId };
    }
    case 'paused_long': {
      return { type: PAUSE_SUBJECT, id: item.id };
    }
    case 'gate_parked':
    case 'step_failed':
    case 'session_capped': {
      return { type: PARK_SUBJECT, id: item.id };
    }
    // A merge conflict parks it, but what clears it is the merge conflict tool, not the park.
    default: {
      return { type: CHANGE_REQUEST_SUBJECT, id: item.id };
    }
  }
}

async function ownFactsExtraOf(
  item: InFlightChangeRequest,
  sources: FactsExtraSources,
): Promise<FactsExtra> {
  // A pause waiting at its stop point is no one's pause; any other is the Dispatcher's or a person's.
  const paused =
    (item.state === 'paused' && item.stop?.stoppedAt == null) ||
    item.attention?.kind === 'paused_long';
  if (paused && sources.dispatcherPause !== undefined) {
    return { dispatcherPause: await sources.dispatcherPause(item.id) };
  }
  switch (item.attention?.kind) {
    case 'not_picked_up':
    case 'cannot_replay': {
      return { workflowRunId: await sources.workflowRunId(item.id) };
    }
    case 'gate_parked': {
      const phase = item.step.phase?.number;
      return { phaseId: phase === undefined ? null : await sources.phaseIdOf(item.id, phase) };
    }
    default: {
      return {};
    }
  }
}

// The sources as the running api reads them: the workflow engine's `health` (the run `describe()`
// answered for) and the phase service's active phases.
// A subject's offers (_plans/next-actions.md 4.5, 5.2): the read
// tools add them (`list_crs`, `explain_cr`, `whats_waiting`); the signal watch keys a cause alone and
// reads none.
export async function offersOfSubject(subject: SubjectRef): Promise<readonly ActionOffer[]> {
  const view = await getNextActions().offers(subject);
  return view.offers;
}

export const portFactsExtraSources: FactsExtraSources = {
  workflowRunId: async (changeRequestId) => {
    const health = await getWorkflowEngine().health(workflowIdFor(changeRequestId));
    return health.runId;
  },
  phaseIdOf: async (changeRequestId, phaseNumber) => {
    const phases = await getPhaseService().findByCrId(changeRequestId);
    return phases.find((p) => p.phaseNumber === phaseNumber)?.id ?? null;
  },
  dispatcherPause: async (changeRequestId) => {
    const live = await getDispatcherPauses().liveOf([changeRequestId]);
    const pause = live.get(changeRequestId);
    if (pause === undefined) return null;
    const names = await displayNumbersOf(pause.waitsFor);
    return { waitsFor: pause.waitsFor.map((id) => names.get(id) ?? id) };
  },
};

// The display numbers of change requests, through the change request service; an id it cannot
// name stays an id.
async function displayNumbersOf(ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const found = await getChangeRequestService()
    .findSummaries(ids)
    // silent-catch-ok: a name that cannot be read stays an id; the sentence still says who paused it.
    .catch(() => []);
  return new Map(found.map((cr) => [cr.id, `CR-${String(cr.crNumber)}`]));
}
