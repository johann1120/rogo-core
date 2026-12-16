import type { CrChange } from './changes.js';
import { CrChangeRefusedError, type CrDocument } from './document.js';

export function mergeOrderRecorded(
  doc: CrDocument,
  change: Extract<CrChange, { kind: 'mergeOrderRecorded' }>,
): CrDocument {
  const { order } = change;
  const ownId = doc.view.progress?.state.crId;
  if (
    order.leftChangeRequestId === order.rightChangeRequestId ||
    (ownId !== undefined &&
      ownId !== order.leftChangeRequestId &&
      ownId !== order.rightChangeRequestId)
  ) {
    throw new CrChangeRefusedError(
      change.kind,
      'merge priority must name two distinct change requests including its owner',
    );
  }
  if (
    (order.firstChangeRequestId === null) !== (order.decidedAt === null) ||
    (order.firstChangeRequestId !== null &&
      order.firstChangeRequestId !== order.leftChangeRequestId &&
      order.firstChangeRequestId !== order.rightChangeRequestId)
  ) {
    throw new CrChangeRefusedError(
      change.kind,
      'merge priority must be pending or name one member as first',
    );
  }
  const orders = doc.view.mergeOrders ?? [];
  const prior = orders.find((one) => one.pairKey === order.pairKey);
  if (
    prior !== undefined &&
    (prior.leftChangeRequestId !== order.leftChangeRequestId ||
      prior.rightChangeRequestId !== order.rightChangeRequestId ||
      (prior.firstChangeRequestId !== null &&
        prior.firstChangeRequestId !== order.firstChangeRequestId))
  ) {
    throw new CrChangeRefusedError(
      change.kind,
      'a recorded merge priority cannot reverse or change its pair',
    );
  }
  return {
    view: {
      ...doc.view,
      mergeOrders:
        prior === undefined
          ? [...orders, order]
          : orders.map((one) => (one.pairKey === order.pairKey ? order : one)),
    },
    generation: doc.generation,
  };
}
