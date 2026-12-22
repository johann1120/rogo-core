import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import { getWorkItemStore } from './ports/WorkItemStore.port.js';
import type { WorkItem } from './types.js';
// The published port `WorkItemCreator` (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 11): a work item created as whoever is calling, with a system's limits, through the same
// validation as the form's (`createWorkItem`).
//
// A system files a Request, a Bug or Tech debt, for its own customer, with that customer's
// client. Rogo's own systems (no customer) are not limited to one customer; none calls this in
// stage 4. No model aid runs on a create, for anyone: the aids are the form's, asked before it
// is sent.

import type { WorkItemInput, WorkItemKind } from '@rogo/api-schemas';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { Actor, SystemActor } from '../../../shared/core/domain/actor.js';
import type { LinkedWorkItem } from '../ports/WorkItemChangeRequests.port.js';
import { SystemCreateRefusedError, type WorkItemCreator } from '../ports/WorkItemCreator.port.js';
import { displayNumber } from './kinds.js';
import { createWorkItem } from './work-item-service.js';

// What a system may file (stage 4, 11 "What a system may call").
const SYSTEM_KINDS: ReadonlySet<WorkItemKind> = new Set(['request', 'bug', 'tech_debt']);

function refuseForSystem(input: WorkItemInput, system: SystemActor): void {
  if (!SYSTEM_KINDS.has(input.kind)) {
    throw new SystemCreateRefusedError(
      'SYSTEM_NOT_ALLOWED',
      'A system files a Request, a Bug or Tech debt.',
    );
  }
  if (system.customerId !== null && input.customerId !== system.customerId) {
    throw new SystemCreateRefusedError('OUTSIDE_CUSTOMER', 'A system files for its own customer.');
  }
}

// A system names only its customer: the client is the customer's, whatever the body said. An
// unknown customer keeps the body's, and the validation says what is wrong.
export async function withClientOfCustomer<T>(body: T): Promise<T> {
  const customerId = (body as { customerId?: unknown } | null)?.customerId;
  if (typeof customerId !== 'string') return body;
  const customer = await getOrgDirectory().customer(customerId);
  return customer === null ? body : { ...body, clientId: customer.clientId };
}

export class WorkItemCreatorService implements WorkItemCreator {
  async create(
    input: WorkItemInput,
    actor: Actor,
    opId: string,
    viewer: Viewer,
    beforeSignal?: (id: string) => Promise<void>,
  ): Promise<LinkedWorkItem> {
    const operation = { opId, payloadDigest: sha256(canonicalJson({ input, actor })) };
    const replay = await getWorkItemStore().replayCreate(input.customerId, operation);
    if (replay !== null) return createdLink(replay);
    let given = input;
    if (actor.kind === 'system') {
      refuseForSystem(input, actor);
      given = await withClientOfCustomer(input);
    }
    const item = await createWorkItem(given, actor, viewer, operation, beforeSignal);
    return createdLink(item);
  }
}
function createdLink(item: WorkItem): LinkedWorkItem {
  return {
    id: item.id,
    customerId: item.customerId,
    kind: item.kind,
    number: item.number,
    displayNumber: displayNumber(item.kind, item.number),
    title: item.title,
    status: item.status,
  };
}
