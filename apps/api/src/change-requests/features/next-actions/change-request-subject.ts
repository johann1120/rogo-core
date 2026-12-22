// A change request as a registered next-actions subject (_plans/next-actions.md 8.1): its reader
// and executors. It answers the attentions no other subject does — a draft's Start and Start
// anyway, through `startCr` (the start route's, through the chain when it has a work item), and the
// pages a quiet step, a stranded run, a merge conflict and a step-in open. The pure parts are
// `core/next-actions/change-request.ts`.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { actorFromId } from '../../../shared/core/domain/actor.js';
import { DomainError } from '../../../shared/core/domain/errors.js';
import {
  type ExecuteOutcome,
  fencedExecutor,
  type Sent,
  type SubjectRegistration,
} from '../../../shared/core/next-actions/index.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getWorkItemsInFlight } from '../../../work-tracking/core/ports/WorkItemsInFlight.port.js';
import {
  CHANGE_REQUEST_CATALOG,
  CHANGE_REQUEST_KINDS,
  CHANGE_REQUEST_SUBJECT,
  type CrAttentionKind,
  type CrSubjectState,
  changeRequestConsequence,
  changeRequestPolicy,
  changeRequestVersionOf,
} from '../../core/next-actions/change-request.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import { getCrStateReader } from '../../core/ports/CrStateReader.port.js';
import { getPipelineView } from '../../core/ports/PipelineView.port.js';
import { startCr } from '../cr-lifecycle.js';

const SUBJECT = Viewer.rogo('a next action reads its subject as it is');

// What the subject reads and sends through, injected so the contract spec fakes them
// (`portChangeRequestOperations` is the api's).
export interface ChangeRequestOperations {
  // What it waits on that this subject answers, and since when; null: nothing.
  read(id: string, viewer: Viewer): Promise<{ state: CrSubjectState; since: string | null } | null>;
  // A person's Start (`anyway`: Start anyway). Throws the start's refusal.
  start(id: string, input: { by: string; anyway: boolean }, viewer: Viewer): Promise<void>;
}

const ANSWERED: ReadonlySet<string> = new Set<CrAttentionKind>([
  'quiet',
  'not_picked_up',
  'cannot_replay',
  'base_conflict',
  'stepped_in',
  'stepped_in_long',
]);

export const portChangeRequestOperations: ChangeRequestOperations = {
  async read(id, viewer: Viewer) {
    const cr = await getChangeRequestService().findById(id);
    if (cr === null) return null;
    if (cr.status === 'draft') {
      // A draft with no work item comes after nothing: its turn has come.
      const links = await getWorkItemsInFlight().links([id], viewer);
      const readiness = links.get(id)?.readiness;
      if (readiness?.kind === 'waits') return null;
      const ended = readiness?.kind === 'ended';
      return {
        state: { kind: 'draft', changeRequestId: id, readiness: ended ? 'ended' : 'ready' },
        since: readiness?.kind === 'ready' ? readiness.since : null,
      };
    }
    const states = await getPipelineView().states([id]);
    const pipeline = states.get(id);
    const kind = pipeline?.attention?.kind;
    if (kind === undefined || !ANSWERED.has(kind)) return null;
    const projection = await getCrStateReader().read(id);
    return {
      state: {
        kind: kind as CrAttentionKind,
        changeRequestId: id,
        activityType: projection?.state.position.activityType ?? null,
      },
      since: pipeline?.since ?? null,
    };
  },
  async start(id, { by, anyway }, viewer: Viewer) {
    await startCr(id, { by: actorFromId(by), anyway }, viewer);
  },
};

async function refusedOn(send: () => Promise<string>): Promise<Sent> {
  try {
    return { status: 'done', says: await send() };
  } catch (error) {
    if (error instanceof DomainError || error instanceof HttpError)
      return { status: 'refused', reason: errorMessage(error, 'Refused.') };
    throw error;
  }
}

export function changeRequestSubject(
  ops: ChangeRequestOperations = portChangeRequestOperations,
): SubjectRegistration<CrSubjectState> {
  const done = new Map<string, ExecuteOutcome>();
  const read = async (id: string) => {
    const found = await ops.read(id, SUBJECT);
    return found === null
      ? null
      : { state: found.state, version: changeRequestVersionOf(found.state, found.since) };
  };
  const currentVersion = async (id: string) => {
    const found = await read(id);
    return found?.version ?? null;
  };
  const start = (anyway: boolean) =>
    fencedExecutor<CrSubjectState>({
      done,
      currentVersion,
      send: ({ id, caller, viewer }) =>
        refusedOn(async () => {
          await ops.start(id, { by: caller.by, anyway }, viewer);
          return anyway ? 'Started anyway.' : 'Started.';
        }),
    });
  const opens = { execute: () => Promise.resolve({ status: 'done' as const, says: 'Open it.' }) };
  return {
    type: CHANGE_REQUEST_SUBJECT,
    kinds: CHANGE_REQUEST_KINDS,
    reader: { read },
    policy: changeRequestPolicy,
    catalog: CHANGE_REQUEST_CATALOG,
    consequence: changeRequestConsequence,
    executors: {
      start: start(false),
      start_anyway: start(true),
      cancel: opens,
      resolve_conflict: opens,
      redo: opens,
      open_session: opens,
      open: opens,
    },
    auditSubject: (id) => ({ changeRequestId: id }),
  };
}
