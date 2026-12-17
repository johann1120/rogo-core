import type { CancelTarget, RequestCancellation } from '../ports/RequestCancellation.port.js';
import { getWorkItemStore } from './ports/WorkItemStore.port.js';
import { setWorkItemStatus } from './work-item-service.js';

export class RequestCancellationService implements RequestCancellation {
  async check(customerId: string, target: CancelTarget, resuming: boolean) {
    const store = getWorkItemStore();
    const row = await store.findById(customerId, target.id);
    if (!row) return false;
    const links = await store.linksOf([row.id]);
    if (links.length > 0) return false;
    if (resuming && row.status === 'canceled' && row.cancelReason === 'wont_do') return true;
    return row.status === 'todo' && row.updatedAt.toISOString() === target.updatedAt;
  }
  async cancel(customerId: string, target: CancelTarget) {
    const current = await getWorkItemStore().findById(customerId, target.id);
    if (current?.status === 'canceled' && current.cancelReason === 'wont_do') return;
    await setWorkItemStatus(
      customerId,
      target.id,
      { status: 'canceled', cancelReason: 'wont_do', duplicateOfId: null },
      new Date(target.updatedAt),
    );
  }
}
