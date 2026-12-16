// The work items' log (_plans/run-logging/run-logging-and-error-handling.md, 13.1). Work tracking
// may not import the api's logger (depcruise), so the composition root registers it here. Left
// unregistered — a unit spec, a script — its lines go nowhere: a log line never fails a write.

import type { Logger } from 'pino';

export type WorkItemLog = Pick<Logger, 'info' | 'warn'>;

function nowhere(): void {
  // An unregistered log writes nothing.
}

const SILENT: WorkItemLog = { info: nowhere, warn: nowhere };

let _log: WorkItemLog = SILENT;

export function registerWorkItemLog(log: WorkItemLog): void {
  _log = log;
}

export function getWorkItemLog(): WorkItemLog {
  return _log;
}

export function resetWorkItemLog(): void {
  _log = SILENT;
}
