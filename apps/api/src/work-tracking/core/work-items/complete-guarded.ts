// The guarded completion `mark_done` goes through (_plans/work-tracking-agent-interface.md, 3.3;
// Risks, "Auto-close race"), in place of the plain status write: Done only if, in the transaction
// that writes it, the work item's status, version, "Done when" lines, links with what each covers
// and its CRs' statuses are still the facts the policy decided on (`completeIfStill`). Otherwise
// nothing is written, and the caller gets the facts as they are now to decide again.
//
// It decides nothing the policy decides: whether every CR completed and every line is covered is
// `policy.ts`'s. It refuses only facts that are no work item ready to close (`closableOn`, as
// `isReadyToClose` reads it), so no expectation, however it was built, closes an open one.
// The person's status route is unchanged: it goes through `setWorkItemStatus`.

import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import { auditAgentAct } from './agent-act.js';
import { type CompletionDrift, type CompletionFacts, closableOn } from './completion.js';
import { getWorkItemStore } from './ports/WorkItemStore.port.js';
import { signalWorkItem } from './signal.js';
import type { WorkItem } from './types.js';

export type GuardedCompletionResult =
  | { completed: true; item: WorkItem }
  // The facts decided on are no work item ready to close; nothing was read or written.
  | { completed: false; reason: 'not_ready' }
  // Something moved since: nothing was written, and `current` is what is there now.
  | { completed: false; reason: 'moved'; moved: CompletionDrift[]; current: CompletionFacts };

// Done when `expected` still holds. With `audit`, the act's one line once Done is written
// (`agent.action_taken`, outcome `done`); a refusal writes none, the act tool records it. The
// Dashboard is told after the write. `WorkItemNotFoundError` when there is none.
export async function completeIfStillReady(
  customerId: string,
  id: string,
  expected: CompletionFacts,
  viewer: Viewer,
  audit?: ActionAuditContext,
): Promise<GuardedCompletionResult> {
  if (!closableOn(expected)) return { completed: false, reason: 'not_ready' };
  const result = await getWorkItemStore().completeIfStill(customerId, id, expected, viewer);
  if (!result.completed) {
    return { completed: false, reason: 'moved', moved: result.moved, current: result.current };
  }
  auditAgentAct(audit, { kind: 'work_item', id });
  await signalWorkItem(customerId, id);
  return { completed: true, item: result.item };
}
