// "This change request moved." The one signal behind the CR page's live
// updates: every adapter that persists something the snapshot shows calls
// `bump` after its write lands. The adapter increments
// `change_requests.revision` atomically and publishes a bare `cr.changed`
// on the event stream; the page answers with one coalesced snapshot refetch
// and rejects a read stamped below the highest revision it has seen.
//
// A notification must never fail the write it follows: `bump` resolves
// `null` (and warns) on any failure, and `null` for a CR that no longer
// exists. It runs outside the caller's transaction on purpose — that keeps
// the port usable from core (`reconcile-ticket.ts`) and from every adapter;
// the only effect is a snapshot read between write and bump carrying new
// state under the old revision, which the client absorbs with one extra
// fetch.

import type { CrChangeReason } from '../domain/workflow.js';

export interface ICrChangeNotifier {
  bump(crId: string, reason: CrChangeReason, phaseId?: string): Promise<number | null>;
}

let _impl: ICrChangeNotifier | undefined;

export function registerCrChangeNotifier(impl: ICrChangeNotifier): void {
  _impl = impl;
}

export function getCrChangeNotifier(): ICrChangeNotifier {
  if (!_impl) {
    throw new Error('ICrChangeNotifier not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetCrChangeNotifier(): void {
  _impl = undefined;
}
