import type { Viewer } from '../../../shared/core/domain/access-scope.js';

export interface WorkItemCompletion {
  complete(customerId: string, workItemId: string, viewer: Viewer): Promise<boolean>;
}

let implementation: WorkItemCompletion | undefined;

export function registerWorkItemCompletion(port: WorkItemCompletion): void {
  implementation = port;
}

export function getWorkItemCompletion(): WorkItemCompletion {
  if (!implementation) throw new Error('WorkItemCompletion not wired');
  return implementation;
}

export function resetWorkItemCompletion(): void {
  implementation = undefined;
}
