import { DISPATCH_DECISION } from '../../../platform/core/domain/settings/dispatcher.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';
// Starting a draft through the chain (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 7a, "Starting a linked draft"), so a note is never lost and readiness is never decided twice
// (`rule.start-goes-through-the-chain`).
//
// 1. Its readiness: `waits` is refused NOT_READY, naming what it waits on; `ended` is refused
//    PREDECESSOR_ENDED unless `anyway` (a person's Start anyway; the Dispatcher never passes it).
// 2. What it carries (`carried.ts`).
// 3. The CR workflow starts it (`ChangeRequestGateway.start`): the start admission decides
//    whether it is held beside started work and claims it once, as `by`
//    (_plans/functional-areas/functional-area-hierarchy.md, 5.3). `anyway` acknowledges an
//    overlap warning too; `exempt` reads no hold.
// 4. Its work item is signalled.
// A change request with no work item starts with nothing carried, through the same admission.
//
// Every start path, and whether the overlap hold applies (held) or not (exempt) — all but the
// last reach the admission in `startChangeRequest`:
// - the work items start route, `POST /api/work-items/change-requests/:crId/start` (the pane's
//   Start and Start anyway, the Dashboard's): here — held, `anyway` acknowledges;
// - `POST /api/change-requests/:id/start`: here when linked, straight to `startChangeRequest`
//   otherwise — held, `anyway` acknowledges either way;
// - change request intake's approval of a single change request (`IntakeService.startIfReady`):
//   here — held, never acknowledged (a refusal leaves it waiting for a person's Start);
// - the Dispatcher (`actOn`): here — held, never acknowledged;
// - `POST /api/dev/change-requests` with `start`, and `POST /api/dev/change-requests/:id/start`
//   (the unseeded cr:test start, `scripts/drive-cr.ts` (cr:drive) and
//   `scripts/reliability-agent.ts`): exempt;
// - dev-seeds (`POST /api/dev/seeds/:id/start`, the seeded cr:test start): exempt — it claims and
//   starts the workflow itself, past the admission.

import { getChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { getOwnerHolds } from '../../../dispatch/core/ports/OwnerHolds.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import type { RecordedActor } from '../../../shared/core/domain/actor.js';
import { StartRefusedError } from '../ports/WorkItemChangeRequests.port.js';

import { auditAgentAct } from './agent-act.js';
import { carriedFor } from './carried.js';
import { chainFacts } from './chain.js';
import { ChangeRequestNotFoundError } from './errors.js';
import { logWorkItem } from './log.js';
import { getWorkItemStore } from './ports/WorkItemStore.port.js';
import { readinessOf } from './readiness.js';
import { signalWorkItem } from './signal.js';

export interface StartLinkedOptions {
  by: RecordedActor;
  // A person's Start anyway: past an ended predecessor, and past an overlap warning.
  anyway?: boolean;
  // The dev start route's: no overlap hold applies.
  exempt?: boolean;
  // An agent's act (_plans/work-tracking-agent-interface.md 3.2): the start's line,
  // `agent.action_taken`, is written once it started. A person's start and the Dispatcher's
  // pass none and write nothing more.
  audit?: ActionAuditContext;
}

export async function requireReadableChain(changeRequestId: string, viewer: Viewer): Promise<void> {
  if (viewer.restrictedTo() && !(await getWorkItemStore().canReadChain(changeRequestId, viewer)))
    throw new StartRefusedError('NOT_READY', 'The full chain is unavailable.');
}

async function refuseHeld(changeRequestId: string, viewer: Viewer): Promise<void> {
  const owners = await getWorkItemStore().workItemsOfChangeRequests([changeRequestId], viewer);
  const owner = owners.get(changeRequestId);
  if (owner === undefined) return;
  const holds = await getOwnerHolds().heldOf(owner.customerId, [owner.id]);
  if (holds.has(owner.id))
    throw new StartRefusedError('OWNER_HOLD', 'It is on hold by the product owner.');
}

export async function startLinked(
  changeRequestId: string,
  options: StartLinkedOptions,
  viewer: Viewer,
): Promise<{ workflowId: string; correlationId: string }> {
  await requireReadableChain(changeRequestId, viewer);
  const facts = await chainFacts([changeRequestId], viewer);
  if (
    viewer.restrictedTo() &&
    facts.comesAfter.get(changeRequestId)?.some((row) => !facts.summaries.has(row.afterId))
  )
    throw new StartRefusedError('NOT_READY', 'The full chain is unavailable.');
  const link = facts.links.get(changeRequestId);
  const gateway = getChangeRequestGateway();
  // What the start admission is told: Start anyway acknowledges an overlap warning too.
  const admission = {
    ...(options.anyway === true && { acknowledged: true }),
    ...(options.exempt === true && { exempt: true }),
  };
  if (link === undefined) {
    const started = await gateway.start(changeRequestId, { by: options.by, ...admission });
    auditAgentAct(options.audit, { kind: 'change_request', id: changeRequestId });
    return started;
  }

  await refuseHeld(changeRequestId, viewer);
  const readiness = readinessOf(changeRequestId, link.createdAt, facts);
  const [summary] = await gateway.summaries([changeRequestId], viewer);
  if (summary === undefined) throw new ChangeRequestNotFoundError(changeRequestId);
  const degreeMode =
    (await getSettings().get(DISPATCH_DECISION, {
      level: 'repository',
      id: summary.repositoryId,
    })) === 'degree';
  if (readiness.kind === 'waits' && !degreeMode) {
    const names = readiness.on.map((on) => on.displayNumber).join(', ');
    throw new StartRefusedError('NOT_READY', `It waits on ${names}.`, readiness);
  }
  if (readiness.kind === 'ended' && options.anyway !== true) {
    const names = readiness.by.map((by) => by.displayNumber).join(', ');
    throw new StartRefusedError(
      'PREDECESSOR_ENDED',
      `${names} ended before it finished: start it anyway, or cancel it.`,
      readiness,
    );
  }
  const carried = await carriedFor(changeRequestId, summary.repositoryId, facts, viewer);
  const started = await gateway.start(changeRequestId, { by: options.by, carried, ...admission });
  auditAgentAct(options.audit, { kind: 'work_item', id: link.workItemId, changeRequestId });
  logWorkItem(
    link.workItemId,
    'work_item.start_linked',
    {
      readiness: readiness.kind,
      anyway: options.anyway === true,
      exempt: options.exempt === true,
      carried: carried.length,
    },
    { changeRequestId },
  );
  // The plan version it starts under (7c: `plan_moved` compares with it).
  const store = getWorkItemStore();
  const latest = await store.latestPlan(link.workItemId);
  if (latest !== null) await store.recordPlanVersion(changeRequestId, latest.version);
  const owners = await store.workItemsOfChangeRequests([changeRequestId], viewer);
  const owner = owners.get(changeRequestId);
  if (owner !== undefined) await signalWorkItem(owner.customerId, owner.id);
  return started;
}
