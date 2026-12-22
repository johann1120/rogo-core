// Creating a work item, as whoever is calling
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 11): the work items feature's
// published write port. `POST /api/work-items` calls it with the request's actor, and any of
// Rogo's own features that files a work item calls it with its built-in system; nothing in
// stage 4 does.
//
// A person creates any kind in any customer, as before. A system creates a Request, a Bug or
// Tech debt, and only in its own customer; its client is the customer's. Either way the work
// item records who created it, and the same validation runs. No model aid runs on a create.

import type { WorkItemInput } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { Actor } from '../../../shared/core/domain/actor.js';
import { DomainError } from '../../../shared/core/domain/errors.js';
import type { LinkedWorkItem } from './WorkItemChangeRequests.port.js';

// Why a system may not create this one: a kind it may not file (SYSTEM_NOT_ALLOWED), or
// another customer (OUTSIDE_CUSTOMER). 403 either way.
export type SystemCreateRefusal = 'SYSTEM_NOT_ALLOWED' | 'OUTSIDE_CUSTOMER';

export class SystemCreateRefusedError extends DomainError {
  constructor(
    readonly refusal: SystemCreateRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'SystemCreateRefusedError';
  }
}

export interface WorkItemCreator {
  // Validates, writes and tells the Dashboard; `WorkItemProblemsError` with every problem, or
  // `SystemCreateRefusedError`.
  create(
    input: WorkItemInput,
    actor: Actor,
    opId: string,
    viewer: Viewer,
    beforeSignal?: (id: string) => Promise<void>,
  ): Promise<LinkedWorkItem>;
}

let _impl: WorkItemCreator | undefined;

export function registerWorkItemCreator(impl: WorkItemCreator): void {
  _impl = impl;
}

export function getWorkItemCreator(): WorkItemCreator {
  if (!_impl) {
    throw new Error('WorkItemCreator not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetWorkItemCreator(): void {
  _impl = undefined;
}

export { WorkItemOperationMismatch } from '../work-items/create-receipts.js';
export { WorkItemProblemsError } from '../work-items/errors.js';
