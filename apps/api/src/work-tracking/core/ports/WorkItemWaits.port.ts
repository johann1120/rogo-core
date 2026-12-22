import type { Viewer } from '../../../shared/core/domain/access-scope.js';
export interface WorkItemWait {
  workItemId: string;
  state: 'waiting' | 'merged' | 'ended';
}
export interface WorkItemWaits {
  of(
    customerId: string,
    workItemIds: readonly string[],
    viewer: Viewer,
  ): Promise<Map<string, WorkItemWait[]>>;
}
