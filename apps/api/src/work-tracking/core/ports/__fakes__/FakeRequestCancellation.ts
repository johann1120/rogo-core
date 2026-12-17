import type { CancelTarget, RequestCancellation } from '../RequestCancellation.port.js';

export class FakeRequestCancellation implements RequestCancellation {
  readonly rows = new Map<
    string,
    { customerId: string; updatedAt: string; linked: boolean; canceled: boolean }
  >();
  check(customerId: string, target: CancelTarget, resuming: boolean) {
    const row = this.rows.get(target.id);
    return Promise.resolve(
      !!row &&
        row.customerId === customerId &&
        !row.linked &&
        (row.canceled ? resuming : row.updatedAt === target.updatedAt),
    );
  }
  async cancel(customerId: string, target: CancelTarget) {
    const row = this.rows.get(target.id);
    if (!row || !(await this.check(customerId, target, true)))
      throw new Error('Stale cancellation');
    row.canceled = true;
  }
}
