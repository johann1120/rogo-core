import {
  type WorkItemChanges,
  WorkItemEditRefusedError,
  type WorkItemEdits,
} from '../WorkItemEdits.port.js';

export interface FakeEditableItem {
  customerId: string;
  updatedAt: string;
  changes: WorkItemChanges;
  underDelivery: string[];
}

export class FakeWorkItemEdits implements WorkItemEdits {
  readonly items = new Map<string, FakeEditableItem>();

  private itemOf(customerId: string, id: string): FakeEditableItem | null {
    const item = this.items.get(id);
    return item?.customerId === customerId ? item : null;
  }

  underDelivery(customerId: string, workItemId: string): Promise<string[]> {
    return Promise.resolve([...(this.itemOf(customerId, workItemId)?.underDelivery ?? [])]);
  }

  edit(
    customerId: string,
    workItemId: string,
    changes: WorkItemChanges,
    expectedUpdatedAt: string,
  ): Promise<{ id: string; updatedAt: string }> {
    const refuse = (refusal: WorkItemEditRefusedError['refusal']) =>
      Promise.reject(new WorkItemEditRefusedError(refusal, refusal));
    const item = this.itemOf(customerId, workItemId);
    if (item === null) return refuse('NOT_FOUND');
    if (item.underDelivery.length > 0) return refuse('DELIVERY_STARTED');
    if (item.updatedAt !== expectedUpdatedAt) return refuse('STALE');
    item.changes = { ...item.changes, ...changes };
    item.updatedAt = new Date(new Date(item.updatedAt).getTime() + 1).toISOString();
    return Promise.resolve({ id: workItemId, updatedAt: item.updatedAt });
  }
}
