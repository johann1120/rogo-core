import type { CrViewMergeOrder } from '@rogo/api-schemas';

export interface MergeOrderCandidate {
  pairKey: string;
  leftChangeRequestId: string;
  leftRef: string;
  rightChangeRequestId: string;
  rightRef: string;
  degree: 3 | 4 | 5;
  reason: string;
  evidenceDigest: string;
  scoredAt: string;
}
export interface MergeOrderNotice {
  customerId: string;
  changeRequestId: string;
  order: CrViewMergeOrder;
  at: Date;
}
export interface IMergeOrders {
  // New high-overlap running pairs become pending. Existing pairs keep reconciling after a
  // member reaches review or stops running; the priority stays fixed even if its score falls.
  reconcile(input: {
    customerId: string;
    changeRequestIds: readonly string[];
    pairs: readonly MergeOrderCandidate[];
    at: Date;
  }): Promise<number>;
}
