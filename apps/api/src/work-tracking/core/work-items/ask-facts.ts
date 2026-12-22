// What "Ask about this work item" reads of a work item (`core/assist-starts/work-item.ts`): its
// customer, how it is named ("RQ-22 <title>", a Request), where it stands and the repositories of
// its projects. Handed to the `work_item` Ask start from the composition root.

import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { WorkItemAskSubject } from '../assist-starts/work-item.js';
import { getWorkItemReader } from '../ports/WorkItemReader.port.js';
import { kindRules } from './kinds.js';
import { getWorkItemStore } from './ports/WorkItemStore.port.js';

// The work item's facts; null when there is no such work item.
export async function workItemAskFacts(
  workItemId: string,
  viewer: Viewer,
): Promise<WorkItemAskSubject | null> {
  const owner = await getWorkItemStore().ownerOf(workItemId);
  if (owner === null) return null;
  const item = await getWorkItemReader().get(owner.customerId, workItemId, viewer);
  if (item === null) return null;
  return {
    customerId: item.customerId,
    displayNumber: item.displayNumber,
    title: item.title,
    noun: kindRules(item.kind).noun,
    status: item.status,
    repositoryIds: item.repositories.map((repository) => repository.id),
  };
}
