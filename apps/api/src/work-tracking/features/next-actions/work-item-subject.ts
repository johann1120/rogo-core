// A work item as a registered next-actions subject (_plans/next-actions.md 7.2): its reader (the
// agent interface's facts) and executors through the services its tools call — the guarded
// completion (`completeIfStillReady`) for Done, the chain's `startLinked` for a ready draft —
// injected so the contract spec fakes them, each fenced on the item's version. The pure parts are
// `core/next-actions/work-item.ts`.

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
import { factsOf, type WorkItemFacts } from '../../core/agent-interface/facts.js';
import {
  readyDraftOf,
  WORK_ITEM_CATALOG,
  WORK_ITEM_KINDS,
  WORK_ITEM_SUBJECT,
  type WorkItemState,
  workItemConsequence,
  workItemPolicy,
  workItemRefOf,
  workItemVersionOf,
} from '../../core/next-actions/work-item.js';
import { getWorkItemChangeRequests } from '../../core/ports/WorkItemChangeRequests.port.js';
import { completeIfStillReady } from '../../core/work-items/complete-guarded.js';
import { completionExpectationOf } from '../../core/work-items/completion.js';

const SUBJECT = Viewer.rogo('a next action reads its subject as it is');

export interface WorkItemOperations {
  facts(customerId: string, workItemId: string, viewer: Viewer): Promise<WorkItemFacts | null>;
  complete(customerId: string, facts: WorkItemFacts, viewer: Viewer): Promise<boolean>;
  startDraft(changeRequestId: string, by: string, viewer: Viewer): Promise<void>;
}

const portWorkItems: WorkItemOperations = {
  async facts(customerId, workItemId, viewer: Viewer) {
    try {
      return await factsOf(customerId, workItemId, viewer);
    } catch (error) {
      if (error instanceof DomainError || error instanceof HttpError) return null;
      throw error;
    }
  },
  async complete(customerId, facts, viewer: Viewer) {
    const result = await completeIfStillReady(
      customerId,
      facts.id,
      completionExpectationOf(facts),
      viewer,
    );
    return result.completed;
  },
  async startDraft(changeRequestId, by, viewer: Viewer) {
    await getWorkItemChangeRequests().startLinked(
      changeRequestId,
      {
        by: actorFromId(by),
        anyway: false,
      },
      viewer,
    );
  },
};

async function refusedOn(send: () => Promise<string | null>): Promise<Sent> {
  try {
    const says = await send();
    return says === null
      ? { status: 'refused', reason: 'It moved since it was read.' }
      : { status: 'done', says };
  } catch (error) {
    if (error instanceof DomainError || error instanceof HttpError)
      return { status: 'refused', reason: errorMessage(error, 'Refused.') };
    throw error;
  }
}

export function workItemSubject(
  ops: WorkItemOperations = portWorkItems,
): SubjectRegistration<WorkItemState> {
  const done = new Map<string, ExecuteOutcome>();
  const read = async (id: string): Promise<WorkItemState | null> => {
    const ref = workItemRefOf(id);
    const facts = ref === null ? null : await ops.facts(ref.customerId, ref.workItemId, SUBJECT);
    return facts === null ? null : { facts };
  };
  const currentVersion = async (id: string) => {
    const state = await read(id);
    return state === null ? null : workItemVersionOf(state);
  };
  const opens = { execute: () => Promise.resolve({ status: 'done' as const, says: 'Open it.' }) };
  return {
    type: WORK_ITEM_SUBJECT,
    kinds: WORK_ITEM_KINDS,
    reader: {
      async read(id) {
        const state = await read(id);
        return state === null ? null : { state, version: workItemVersionOf(state) };
      },
    },
    policy: workItemPolicy,
    catalog: WORK_ITEM_CATALOG,
    auditSubject: (id) => {
      const ref = workItemRefOf(id);
      return ref === null ? {} : { workItemId: ref.workItemId };
    },
    consequence: workItemConsequence,
    executors: {
      mark_done: fencedExecutor<WorkItemState>({
        done,
        currentVersion,
        send: ({ snapshot, viewer }) =>
          refusedOn(async () =>
            (await ops.complete(snapshot.state.facts.customerId, snapshot.state.facts, viewer))
              ? `${snapshot.state.facts.displayNumber} is Done.`
              : null,
          ),
      }),
      start_ready_draft: fencedExecutor<WorkItemState>({
        done,
        currentVersion,
        send: ({ snapshot, caller, viewer }) =>
          refusedOn(async () => {
            const draft = readyDraftOf(snapshot.state.facts);
            if (draft === null) return null;
            await ops.startDraft(draft, caller.by, viewer);
            return 'The draft started.';
          }),
      }),
      start_intake: opens,
      order_after: opens,
    },
  };
}
