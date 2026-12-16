// Leaving the wait for a preview lease without taking one
// (_plans/rogo-preview-cap-and-build.md, 2.2): a redo that rewinds a CR out of
// `preview_deploy`, or a deploy file that no longer asks for a preview. The
// CR's `waiting` row goes, so the snapshot drops its `previewWait` and the
// reconcile has nothing stale to find. A `held` lease is NEVER released here:
// that is a preview that may exist, and only a successful `stop` or the
// leftover reaper gives it back.
//
// No waiter is signalled: a waiting row holds no slot, so removing one frees
// nothing. Idempotent: no row, or a held one, is a no-op.

import type { IPreviewLeaseStore } from '../ports/PreviewLeaseStore.port.js';

// True when a `waiting` row was removed.
export async function releaseWaitingLease(
  previewLeases: Pick<IPreviewLeaseStore, 'find' | 'release'>,
  changeRequestId: string,
): Promise<boolean> {
  const lease = await previewLeases.find(changeRequestId);
  if (lease?.state !== 'waiting') return false;
  return previewLeases.release(changeRequestId);
}
