import { randomUUID } from 'node:crypto';
import type { SignalOutbox } from '../../platform/core/agent-signals/SignalOutbox.port.js';
import { newCrSignal } from '../core/agent-interface/cr-signal-rows.js';
import type { MergeOrderNotice } from '../core/ports/MergeOrders.port.js';

export async function writeMergeOrderSignal(
  outbox: Pick<SignalOutbox, 'write'>,
  notice: MergeOrderNotice,
): Promise<void> {
  const { order, changeRequestId, customerId, at } = notice;
  const id = randomUUID();
  const causeKey = `dispatch_merge_order:${order.pairKey}:${order.firstChangeRequestId ?? 'pending'}:${changeRequestId}`;
  await outbox.write(
    newCrSignal({
      id,
      type: 'cr.signal.needs_you',
      changeRequestId,
      customerId,
      causeKey,
      at,
      data: {
        signalId: id,
        changeRequestId,
        customerId,
        state: 'moving',
        causeKind: null,
        causeKey,
        suggestedTool: 'explain_cr',
        approvalRequestId: null,
        approveUrl: null,
        outcome: null,
        prUrl: null,
        mergeOrder: {
          pairKey: order.pairKey,
          leftChangeRequestId: order.leftChangeRequestId,
          rightChangeRequestId: order.rightChangeRequestId,
          firstChangeRequestId: order.firstChangeRequestId,
          degree: order.degree,
        },
      },
    }),
  );
}
