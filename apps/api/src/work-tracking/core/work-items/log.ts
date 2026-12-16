// A work item's narrative line (_plans/run-logging/run-logging-and-error-handling.md, 13.1):
// written in the work item's frame, so `workItemId` — and a change request's id, when the line is
// about one — comes from the frame, never by hand. Inside an HTTP `/work-items/:id` frame it is
// the same id; a create, an MCP tool or a proposal's filing enters it here.

import { type RunIds, withRunContext } from '../../../run-context.js';
import { getWorkItemLog } from './ports/WorkItemLog.port.js';

export function logWorkItem(
  workItemId: string,
  message: string,
  fields: Record<string, unknown> = {},
  ids: Omit<RunIds, 'workItemId'> = {},
): void {
  withRunContext({ ...ids, workItemId }, () => {
    getWorkItemLog().info(fields, message);
  });
}
