import { schemaIssueList, type WorkItemInput, workItemInputSchema } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import {
  type WorkItemChanges,
  WorkItemEditRefusedError,
  type WorkItemEdits,
} from '../ports/WorkItemEdits.port.js';
import { StaleWorkItemError, WorkItemProblemsError } from './errors.js';
import { getWorkItemStore } from './ports/WorkItemStore.port.js';
import type { WorkItem } from './types.js';
import { liveChangeRequests } from './work-item-change-requests.js';
import { updateWorkItem } from './work-item-service.js';

const ENDED: ReadonlySet<string> = new Set(['cancelled', 'failed']);

export function inputWithChanges(item: WorkItem, changes: WorkItemChanges): WorkItemInput {
  const current: Record<string, unknown> = { ...item };
  delete current['attachmentIds'];
  const parsed = workItemInputSchema.safeParse({
    ...current,
    ...changes,
    status: item.status,
    cancelReason: item.cancelReason,
    duplicateOfId: item.duplicateOfId,
  });
  if (parsed.success) return parsed.data;
  throw new WorkItemProblemsError(
    schemaIssueList(parsed.error, { root: '' }).map(({ path, message }) => ({
      field: path,
      message,
    })),
  );
}

export class WorkItemEditsService implements WorkItemEdits {
  async underDelivery(customerId: string, workItemId: string, viewer: Viewer): Promise<string[]> {
    const store = getWorkItemStore();
    if ((await store.findById(customerId, workItemId, viewer)) === null) return [];
    const { live } = await liveChangeRequests(await store.linksOf([workItemId], viewer), viewer);
    return live.filter((cr) => !ENDED.has(cr.status)).map((cr) => cr.displayNumber);
  }

  async edit(
    customerId: string,
    workItemId: string,
    changes: WorkItemChanges,
    expectedUpdatedAt: string,
    viewer: Viewer,
  ) {
    const item = await getWorkItemStore().findById(customerId, workItemId, viewer);
    if (item === null) throw new WorkItemEditRefusedError('NOT_FOUND', 'Work item not found');
    const started = await this.underDelivery(customerId, workItemId, viewer);
    if (started.length > 0)
      throw new WorkItemEditRefusedError(
        'DELIVERY_STARTED',
        `The work item already has ${started.join(', ')}: cancel it before replacing the work item's text.`,
      );
    try {
      const updated = await updateWorkItem(
        workItemId,
        inputWithChanges(item, changes),
        new Date(expectedUpdatedAt),
        viewer,
      );
      return { id: updated.id, updatedAt: updated.updatedAt.toISOString() };
    } catch (error) {
      if (error instanceof StaleWorkItemError)
        throw new WorkItemEditRefusedError('STALE', error.message, { cause: error });
      throw error;
    }
  }
}
