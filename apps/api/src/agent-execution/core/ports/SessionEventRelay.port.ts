// Where a stored session event goes after the log (_plans/mvp-rework/04-join-any-session.md,
// "Watching a headless run"): a headless run's events are appended in the WORKER, where no
// realtime room exists, so each stored event is published here and the api — which holds the
// rooms — emits it to the session key's room. Not the workflow stream: every stream consumer would
// see the volume.
//
// Pub/sub may lose a message. The row is already stored, so a viewer that sees a gap in `seq`
// reads the tail again (`useSession`, `since=<last seq>`).

import type { SessionEvent } from './session-tools.js';

export interface ISessionEventRelay {
  // Publishes one stored event (seq ≥ 1). A failure is the caller's to log: the row is stored.
  publish(event: SessionEvent): Promise<void>;
  // Every published event, in this process; returns the unsubscribe.
  subscribe(listener: (event: SessionEvent) => void): () => void;
}

let _impl: ISessionEventRelay | undefined;

export function registerSessionEventRelay(impl: ISessionEventRelay): void {
  _impl = impl;
}

// Undefined where none is wired (a spec, a process with no Redis): the events are still stored.
export function findSessionEventRelay(): ISessionEventRelay | undefined {
  return _impl;
}

export function resetSessionEventRelay(): void {
  _impl = undefined;
}
