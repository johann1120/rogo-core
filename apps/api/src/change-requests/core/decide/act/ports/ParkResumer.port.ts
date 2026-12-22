import type { Viewer } from '../../../../../shared/core/domain/access-scope.js';
// The Resume an answer may send on its own (_plans/jev/jev-pilots-implementation.md 7.2): the same
// `resume` signal the control route sends, with the same checks in front of it — the change
// request exists, has started and is not closed, and its workflow can act — and the same
// `cr.control_requested` audit fact, under the actor it is given (`system:decisions`). The checks
// and the signal are one call, so nothing runs between them.
//
// The production adapter is the control service itself
// (`features/next-actions/park-subject.ts` `ActParkResumer`, the park's `resume` offer through `act`).

export type ResumeSent =
  | { readonly sent: true }
  // The control service's checks refused it: nothing was sent.
  | { readonly sent: false; readonly refused: string };

export interface IParkResumer {
  // A refusal by the checks resolves `{ sent: false }`; a failure to send rejects.
  resume(changeRequestId: string, by: string, viewer: Viewer): Promise<ResumeSent>;
}

let _impl: IParkResumer | undefined;

export function registerParkResumer(impl: IParkResumer): void {
  _impl = impl;
}

export function getParkResumer(): IParkResumer {
  if (!_impl) {
    throw new Error('IParkResumer not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

export function resetParkResumer(): void {
  _impl = undefined;
}
