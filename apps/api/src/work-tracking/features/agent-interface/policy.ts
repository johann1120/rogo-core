// The work tracking agent interface's policy (_plans/work-tracking-agent-interface.md, 3.1): for
// each act tool, whether the operations System may act alone or must ask a person first. Pure —
// the act tools (`act-tools.ts`) read the work item's facts (`factsOf`) and hand them in, and the
// same facts give the same decision. The policy lives here and nowhere else: never in a prompt, so
// a model cannot widen it, and an approval is a person-only route, so a model cannot approve its
// own request (Notes, "Policy in code").
//
// Only `mark_done` can act alone, and only when all of these hold:
//   - it is ready to close (`isReadyToClose`: open, every change request closed, at least one
//     completed);
//   - every change request linked to it is `completed` — none failed or was cancelled;
//   - no "Done when" line is uncovered.
// Done is the one transition nothing else makes, and these facts prove it (Notes, "Why
// `mark_done` only"): linking a change request already moves To Do to In Progress, and the
// Dispatcher already starts ready drafts.
//
// Every other case of every tool is `approval`. That includes a choice: a Request or a Bug whose
// first change request failed and whose replacement completed always needs approval to close,
// because a failed change request stays linked and "every linked change request completed" does
// not hold — a person, not the agent, says the replacement delivered what the first one did not.
//
// What an approval overrides: these conditions only. A person's approval is never the authority for
// the checks the services make right next to their mutation (the guarded completion's facts, the
// version, the chain's cycle and customer checks, a link's repositories and covers), nor for the
// stored facts — an approve on facts that moved is STALE and nothing is done.

import { countOf } from '@rogo/api-schemas/primitives';
import type { PolicyVerdict } from '../../../platform/features/agent-interface/act-tool.js';
import type { WorkActToolName, WorkItemFacts } from '../../core/agent-interface/facts.js';

export type { PolicyVerdict } from '../../../platform/features/agent-interface/act-tool.js';

// Why `mark_done` acts alone, or why it may not.
function markDone(facts: WorkItemFacts): PolicyVerdict {
  const name = facts.displayNumber;
  if (!facts.readyToClose) {
    return {
      decision: 'approval',
      reason: `${name} is not ready to close (it is closed already, has no change request, or one is still open, or none completed): a person decides whether it is Done.`,
    };
  }
  const notCompleted = facts.changeRequests.filter((cr) => cr.status !== 'completed');
  if (notCompleted.length > 0) {
    const names = notCompleted.map((cr) => `${cr.displayNumber} ${cr.status}`).join(', ');
    return {
      decision: 'approval',
      reason: `Not every change request of ${name} completed (${names}): a person decides whether it is Done.`,
    };
  }
  if (facts.uncovered.length > 0) {
    return {
      decision: 'approval',
      reason: `${countOf(facts.uncovered.length, '“Done when” line')} of ${name} no change request covers: a person decides whether it is Done.`,
    };
  }
  return {
    decision: 'alone',
    reason: `${name} is ready to close: every change request of it completed and every “Done when” line is covered.`,
  };
}

const ALWAYS_APPROVAL: Record<Exclude<WorkActToolName, 'mark_done'>, string> = {
  set_status: 'A status change is a person’s decision: it always needs approval.',
  edit_work_item:
    'An edit of a work item’s words or projects is a person’s decision: it always needs approval.',
  start_anyway:
    'Starting a draft past an ended predecessor is a person’s decision: it always needs approval.',
  order_after: 'A change to the chain is a person’s decision: it always needs approval.',
  remove_order: 'A change to the chain is a person’s decision: it always needs approval.',
  link_change_request: 'A link made by hand is a person’s decision: it always needs approval.',
  unlink_change_request: 'An unlink is a person’s decision: it always needs approval.',
  convert_to_epic: 'Making it an Epic is a person’s decision: it always needs approval.',
  work_item_delete: 'Deleting a work item is a person’s decision: it always needs approval.',
  work_item_duplicate:
    'A new work item made from another is a person’s decision: it always needs approval.',
};

export function workPolicyOf(tool: WorkActToolName, facts: WorkItemFacts): PolicyVerdict {
  if (tool === 'mark_done') return markDone(facts);
  // eslint-disable-next-line security/detect-object-injection -- `tool` is a WorkActToolName, the table's own keys
  return { decision: 'approval', reason: ALWAYS_APPROVAL[tool] };
}
