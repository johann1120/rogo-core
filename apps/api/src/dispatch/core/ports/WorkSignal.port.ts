// Something the Dashboard shows changed, from whichever process changed it
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b). One method.
//
// Change requests need none: `cr.changed` already crosses from the worker. An
// intake moves in the worker too (a headless run), where no socket exists, so
// the signal is carried over Redis and the api forwards it to the customer's
// room. A lost signal costs a delay: the page re-reads every minute.

import type { InFlightSubject } from '@rogo/api-schemas';

export interface WorkSignal {
  // Never throws: a failed signal is logged and the write it follows stands.
  changed(customerId: string, subject: InFlightSubject, created?: boolean): Promise<void>;
}

let _impl: WorkSignal | undefined;

export function registerWorkSignal(impl: WorkSignal): void {
  _impl = impl;
}

export function getWorkSignal(): WorkSignal {
  if (!_impl) {
    throw new Error('WorkSignal not wired. Call wireSharedPorts() first.');
  }
  return _impl;
}

export function resetWorkSignal(): void {
  _impl = undefined;
}
