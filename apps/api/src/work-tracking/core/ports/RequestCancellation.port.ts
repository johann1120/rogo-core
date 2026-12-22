import type { Viewer } from '../../../shared/core/domain/access-scope.js';
export interface CancelTarget {
  id: string;
  updatedAt: string;
}

export interface RequestCancellation {
  check(
    customerId: string,
    target: CancelTarget,
    resuming: boolean,
    viewer: Viewer,
    endedDelivery?: boolean,
  ): Promise<boolean>;
  cancel(customerId: string, target: CancelTarget, viewer: Viewer): Promise<void>;
}
