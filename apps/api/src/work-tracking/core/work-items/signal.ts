// A work item the Dashboard shows changed
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b): made, edited,
// its status moved, made an Epic, a change request linked or unlinked,
// deleted. Sent after the write; the page re-reads.
//
// `WorkSignal` never throws: its adapter logs its own failures. One that
// throws anyway costs the page a re-read, never the write it follows — and is
// logged with its error, in the work item's frame.

import { getWorkSignal } from '../../../dispatch/core/ports/WorkSignal.port.js';
import { withRunContext } from '../../../run-context.js';
import { getWorkItemLog } from './ports/WorkItemLog.port.js';

// A signal left unwired still throws: that is a wiring fault, not a lost signal.
export async function signalWorkItem(
  customerId: string,
  id: string,
  created = false,
): Promise<void> {
  const signal = getWorkSignal();
  try {
    await signal.changed(customerId, { type: 'work_item', id }, created);
  } catch (error) {
    // The page's minute re-read shows it.
    withRunContext({ customerId, workItemId: id }, () => {
      getWorkItemLog().warn({ err: error }, 'work_signal.failed');
    });
  }
}
