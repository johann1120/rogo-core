// A workflow's log line (_plans/failure-logging-and-diagnosis.md, Phase 2; every level since
// _plans/run-logging/run-logging-and-error-handling.md, 0.5 — the run's narrative is at info).
// `wf.log` is a sink call, never a command, so replay is untouched; outside a workflow (a unit
// spec driving step code directly) it throws, so there it is a no-op.

import { truncate } from '@rogo/api-schemas/primitives';
import * as wf from '@temporalio/workflow';

export type WorkflowLogLevel = 'debug' | 'info' | 'warn' | 'error';

export function workflowLog(
  level: WorkflowLogLevel,
  message: string,
  attrs: Record<string, unknown>,
): void {
  if (!wf.inWorkflowContext()) return;
  switch (level) {
    case 'debug': {
      wf.log.debug(message, attrs);
      return;
    }
    case 'info': {
      wf.log.info(message, attrs);
      return;
    }
    case 'warn': {
      wf.log.warn(message, attrs);
      return;
    }
    case 'error': {
      wf.log.error(message, attrs);
      return;
    }
  }
}

// A reason or message carried on a narrative line, cut to `max` characters with the cut noted
// (`… [N more]`, inside `max`): a line names what happened, it never carries the payload (the
// park's evidence keeps the whole text). `primitives` is the one import a workflow file may take.
export function boundedText(text: string | null | undefined, max = 500): string | undefined {
  if (text === null || text === undefined) return undefined;
  return truncate(text, max, { noting: true });
}
