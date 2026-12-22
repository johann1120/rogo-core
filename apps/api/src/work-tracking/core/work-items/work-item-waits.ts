import { getChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { WorkItemWait, WorkItemWaits } from '../ports/WorkItemWaits.port.js';
import { getWorkItemStore } from './ports/WorkItemStore.port.js';
import { itemWaitState } from './readiness.js';

interface SeenMerges {
  mergesSeen(customerId: string): Promise<readonly { changeRequestId: string }[]>;
}
export class WorkItemWaitsService implements WorkItemWaits {
  constructor(private readonly seen: () => SeenMerges) {}
  async of(customerId: string, workItemIds: readonly string[], viewer: Viewer) {
    const out = new Map<string, WorkItemWait[]>();
    if (workItemIds.length === 0) return out;
    const store = getWorkItemStore();
    const edges = await store.workItemOrder({ later: [...workItemIds] }, viewer);
    if (edges.length === 0) return out;
    const ids = new Set(edges.flatMap((edge) => [edge.workItemId, edge.afterWorkItemId]));
    const sources = await store.listSources(customerId, viewer, [...ids]);
    const items = new Map(sources.map((item) => [item.id, item]));
    const changes = [
      ...new Set(edges.flatMap((edge) => items.get(edge.afterWorkItemId)?.changeRequestIds ?? [])),
    ];
    const summaries =
      changes.length > 0 ? await getChangeRequestGateway().summaries(changes, viewer) : [];
    const completed = summaries.filter((row) => row.status === 'completed').map((row) => row.id);
    const merged = new Set<string>();
    if (completed.length > 0) {
      const [recorded, closed] = await Promise.all([
        this.seen().mergesSeen(customerId),
        getChangeRequestGateway().completedFacts(completed, viewer),
      ]);
      for (const row of recorded) merged.add(row.changeRequestId);
      for (const [id, facts] of closed) if (facts.mergeSha) merged.add(id);
    }
    const byId = new Map(summaries.map((row) => [row.id, row]));
    for (const { workItemId, afterWorkItemId } of edges) {
      const earlier = items.get(afterWorkItemId);
      if (!earlier || !items.has(workItemId)) continue;
      const rows = out.get(workItemId) ?? [];
      rows.push({ workItemId: earlier.id, state: itemWaitState(earlier, byId, merged) });
      out.set(workItemId, rows);
    }
    return out;
  }
}
