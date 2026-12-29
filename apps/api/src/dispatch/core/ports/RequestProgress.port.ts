import type { SiteStation, SiteStatus, SiteWorkflow } from '@rogo/site-api';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';

export interface ProgressPart {
  id: string;
  kind: 'request' | 'bug' | 'idea';
  state: 'todo' | 'in_progress' | 'done' | 'canceled' | null;
  title: string;
  changedAt: string;
  changeRequestIds: readonly string[];
  question?: 'you' | 'delivery';
  waits?: readonly { workItemId: string; state: 'waiting' | 'merged' | 'ended' }[];
  held?: { by: string; at: string };
  start?: 'manual' | 'auto';
}

export interface ProgressRequest extends ProgressPart {
  parts?: readonly ProgressPart[];
  canClose?: boolean;
}

export interface RequestFunctionalArea {
  projectId: string;
  repositoryId: string;
  id: string;
}

export interface RequestProgress {
  statusOf(
    customerId: string,
    requests: readonly ProgressRequest[],
    viewer: Viewer,
  ): Promise<Map<string, SiteStatus>>;
  workflowOf(customerId: string, request: ProgressRequest, viewer: Viewer): Promise<SiteWorkflow>;
  stations(): SiteStation[];
  functionalAreasOf(
    customerId: string,
    requests: readonly ProgressRequest[],
    viewer: Viewer,
  ): Promise<Map<string, RequestFunctionalArea[]>>;
}

let implementation: RequestProgress | undefined;

export function registerRequestProgress(port: RequestProgress): void {
  implementation = port;
}

export function getRequestProgress(): RequestProgress {
  if (!implementation) throw new Error('RequestProgress not wired');
  return implementation;
}

export function resetRequestProgress(): void {
  implementation = undefined;
}
