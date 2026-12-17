import type { WorkItemWait, WorkItemWaits } from '../WorkItemWaits.port.js';
export class FakeWorkItemWaits implements WorkItemWaits {
  readonly rows = new Map<string, Map<string, WorkItemWait[]>>();
  async of(customerId: string, workItemIds: readonly string[]) {
    const out = new Map<string, WorkItemWait[]>();
    for (const id of workItemIds) {
      const rows = this.rows.get(customerId)?.get(id);
      if (rows?.length) out.set(id, structuredClone(rows));
    }
    return out;
  }
}
