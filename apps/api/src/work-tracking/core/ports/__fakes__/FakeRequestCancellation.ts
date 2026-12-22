import { Viewer } from '../../../../shared/core/domain/access-scope.js';
import type { CancelTarget, RequestCancellation } from '../RequestCancellation.port.js';

export class FakeRequestCancellation implements RequestCancellation {
  readonly rows = new Map<
    string,
    {
      customerId: string;
      updatedAt: string;
      linked: boolean;
      canceled: boolean;
      ended?: boolean;
    }
  >();
  check(
    customerId: string,
    target: CancelTarget,
    resuming: boolean,
    _viewer: Viewer,
    endedDelivery = false,
  ) {
    const row = this.rows.get(target.id);
    return Promise.resolve(
      !!row &&
        row.customerId === customerId &&
        (!row.linked || (endedDelivery && row.ended === true)) &&
        (row.canceled ? resuming : row.updatedAt === target.updatedAt),
    );
  }
  async cancel(customerId: string, target: CancelTarget) {
    const row = this.rows.get(target.id);
    if (!row || !(await this.check(customerId, target, true, Viewer.system(null), true)))
      throw new Error('Stale cancellation');
    row.canceled = true;
  }
}
