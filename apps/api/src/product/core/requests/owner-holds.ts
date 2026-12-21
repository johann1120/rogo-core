import type { OwnerHold, OwnerHolds } from '../../../dispatch/core/ports/OwnerHolds.port.js';
import type { IFeatureLinkStore } from '../ports/FeatureLinkStore.port.js';
import type { RequestHolds } from '../ports/RequestHolds.port.js';

export class ProductOwnerHolds implements OwnerHolds {
  constructor(
    private readonly links: Pick<IFeatureLinkStore, 'getAreas'>,
    private readonly holds: Pick<RequestHolds, 'ofRequests'>,
  ) {}

  async heldOf(
    customerId: string,
    workItemIds: readonly string[],
  ): Promise<Map<string, OwnerHold>> {
    const unique = [...new Set(workItemIds)];
    const links = await Promise.all(unique.map((id) => this.links.getAreas(customerId, id)));
    const requestOf = new Map(
      links.flatMap((link) => (link === null ? [] : [[link.workItemId, link.requestId] as const])),
    );
    const holds = await this.holds.ofRequests(customerId, [...new Set(requestOf.values())]);
    const byRequest = new Map(holds.map((hold) => [hold.requestId, hold]));
    const held = new Map<string, OwnerHold>();
    for (const [workItemId, requestId] of requestOf) {
      const hold = byRequest.get(requestId);
      if (hold !== undefined)
        held.set(workItemId, {
          workItemId,
          requestId,
          heldBy: hold.heldBy,
          heldAt: hold.heldAt.toISOString(),
        });
    }
    return held;
  }
}
