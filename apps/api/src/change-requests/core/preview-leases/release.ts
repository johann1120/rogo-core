// Giving a preview lease back (_plans/rogo-preview-cap-and-build.md, 1.6).
// Every release path calls this — cleanup after a successful `stop`, a failed
// deploy whose `stop` succeeded, the leftover reaper, the reconcile, CR delete
// and the operator's release — so no path forgets to wake the waiters.
//
// The signal is best-effort per waiter: a waiting workflow also re-checks on
// its 30-minute fallback, so a lost signal costs time, never the CR.

import type { CrInputReceipt } from '../ports/CrControlInputs.port.js';
import type { IPreviewLeaseStore } from '../ports/PreviewLeaseStore.port.js';
import { type DeliverCrInput, requireCrInput } from '../state/control-inputs.js';

// The signal a waiting `crWorkflow` listens for (`signals-queries.ts`).
export const PREVIEW_LEASE_FREED_SIGNAL = 'previewLeaseFreed';

export interface ReleasePreviewLeaseDeps {
  previewLeases: Pick<IPreviewLeaseStore, 'release' | 'waiters'>;
  deliverInput?: (input: DeliverCrInput) => Promise<CrInputReceipt>;
  onSignalError?: (workflowId: string, error: unknown) => void;
}

export interface ReleasePreviewLeaseResult {
  released: boolean;
  signalled: string[];
}

export async function releasePreviewLease(
  deps: ReleasePreviewLeaseDeps,
  changeRequestId: string,
): Promise<ReleasePreviewLeaseResult> {
  const released = await deps.previewLeases.release(changeRequestId);
  const all = await deps.previewLeases.waiters();
  const waiters = all.filter((w) => w.changeRequestId !== changeRequestId);
  const signalled: string[] = [];
  for (const waiter of waiters) {
    try {
      await (deps.deliverInput ?? requireCrInput)({
        changeRequestId: waiter.changeRequestId,
        action: { kind: 'preview_available' },
        source: {
          kind: 'event',
          id: `preview-freed:${changeRequestId}:${waiter.requestedAt.toISOString()}`,
        },
      });
      signalled.push(waiter.workflowId);
    } catch (error) {
      deps.onSignalError?.(waiter.workflowId, error);
    }
  }
  return { released, signalled };
}
