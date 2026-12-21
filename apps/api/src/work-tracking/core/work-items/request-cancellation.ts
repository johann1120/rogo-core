import type { CancelTarget, RequestCancellation } from '../ports/RequestCancellation.port.js';
import { getWorkItemStore } from './ports/WorkItemStore.port.js';
import { setWorkItemStatus } from './work-item-service.js';

export interface RequestCancellationDeps {
  readonly ended?: (changeRequestIds: readonly string[]) => Promise<boolean>;
}

export class RequestCancellationService implements RequestCancellation {
  constructor(private readonly deps: RequestCancellationDeps = {}) {}

  async check(customerId: string, target: CancelTarget, resuming: boolean, endedDelivery = false) {
    const store = getWorkItemStore();
    const row = await store.findById(customerId, target.id);
    if (!row) return false;
    const links = await store.linksOf([row.id]);
    const ended = links.length > 0 && endedDelivery && (await this.endedLinks(links));
    if (links.length > 0 && !ended) return false;
    if (resuming && row.status === 'canceled' && row.cancelReason === 'wont_do') return true;
    const open = row.status === 'todo' || (ended && row.status === 'in_progress');
    return open && row.updatedAt.toISOString() === target.updatedAt;
  }

  private async endedLinks(links: readonly { changeRequestId: string }[]): Promise<boolean> {
    if (this.deps.ended === undefined) return false;
    return this.deps.ended(links.map((link) => link.changeRequestId));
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
