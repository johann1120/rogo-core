import type { WorkItem } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { DomainError } from '../../../shared/core/domain/errors.js';

export type WorkItemChanges = Readonly<Record<string, unknown>>;

export class WorkItemEditRefusedError extends DomainError {
  constructor(
    readonly refusal: 'NOT_FOUND' | 'STALE' | 'DELIVERY_STARTED',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'WorkItemEditRefusedError';
  }
}

export interface WorkItemEdits {
  underDelivery(customerId: string, workItemId: string, viewer: Viewer): Promise<string[]>;
  edit(
    customerId: string,
    workItemId: string,
    changes: WorkItemChanges,
    expectedUpdatedAt: string,
    viewer: Viewer,
  ): Promise<Pick<WorkItem, 'id' | 'updatedAt'>>;
}

let implementation: WorkItemEdits | undefined;
export function registerWorkItemEdits(port: WorkItemEdits): void {
  implementation = port;
}
export function getWorkItemEdits(): WorkItemEdits {
  if (!implementation) throw new Error('WorkItemEdits not wired');
  return implementation;
}
export function resetWorkItemEdits(): void {
  implementation = undefined;
}
