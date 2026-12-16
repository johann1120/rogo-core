// A Dispatcher stall told to whoever watches its root (_plans/dispatcher-keeps-work-moving.md 5.4):
// one `cr.signal.stuck` per stall — its cause key names the root and the action, so the same stall
// is written once — carrying the one action a person must take and its evidence (`stall`), with
// `next_to_run` as the suggested tool. Written to the signal outbox; the agent signals' relay
// publishes what is unpublished.

import { randomUUID } from 'node:crypto';

import type { SignalOutbox } from '../../platform/core/agent-signals/SignalOutbox.port.js';
import { shortDigest } from '../../shared/core/domain/content-digest.js';
import { newCrSignal } from '../core/agent-interface/cr-signal-rows.js';

// The stall as the Dispatcher names it (`dispatch/core/stall.ts`), read structurally.
export interface StallToSignal {
  readonly customerId: string;
  readonly changeRequestId: string;
  readonly action: string;
  readonly evidence: Readonly<Record<string, unknown>>;
}

export function stallCauseKey(stall: StallToSignal): string {
  return `dispatch_stall:${stall.changeRequestId}:${shortDigest(stall.action, 16)}`;
}

export async function writeStallSignal(
  outbox: Pick<SignalOutbox, 'write'>,
  stall: StallToSignal,
  now: Date = new Date(),
): Promise<void> {
  const id = randomUUID();
  const causeKey = stallCauseKey(stall);
  await outbox.write(
    newCrSignal({
      id,
      type: 'cr.signal.stuck',
      changeRequestId: stall.changeRequestId,
      customerId: stall.customerId,
      causeKey,
      data: {
        signalId: id,
        changeRequestId: stall.changeRequestId,
        customerId: stall.customerId,
        state: 'stuck',
        causeKind: null,
        causeKey,
        suggestedTool: 'next_to_run',
        approvalRequestId: null,
        approveUrl: null,
        outcome: null,
        prUrl: null,
        stall: { action: stall.action, evidence: { ...stall.evidence } },
      },
      at: now,
    }),
  );
}
