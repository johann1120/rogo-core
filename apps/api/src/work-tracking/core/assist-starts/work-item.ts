// "Ask about this work item" as an Ask start: the `work_item` entry of the Ask registry, for
// grooming a work item after it is created — reading it, its intakes and its change requests, and
// offering the edits the person asks for, each a card they approve. What it says of a work item:
//
//   customerOf  the work item's customer; null: no such work item (NOT_FOUND)
//   subjectOf   "RQ-22 <title>", the window's "Ask about RQ-22", the prompt lines (what it is,
//               where it stood when the Ask opened, that it may be groomed at any time), the opening
//               (read it with explain_work_item, wait)
//   codeOf      its projects' repositories at their default branch, each only while it is the
//               conversation's customer's (repositories can move between customers)
//
// Read and joined under `work.view`, as an intake's Ask is. The facts come in through `deps`, from
// the composition root (the work item read port), never the store.

import type { AskStartKind, AskSubject } from '../../../agent-execution/core/assist/starts.js';
import type { WorkspaceNeed } from '../../../agent-execution/core/ports/ConversationWorkspaces.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';

// What the start reads of a work item.
export interface WorkItemAskSubject {
  readonly customerId: string;
  // 'RQ-22'
  readonly displayNumber: string;
  readonly title: string;
  // 'Request', 'Bug'… — the kind as the page names it.
  readonly noun: string;
  readonly status: string;
  // Its projects' repositories.
  readonly repositoryIds: readonly string[];
}

export interface WorkItemAskStartDeps {
  // The work item; null when there is no such work item.
  workItemOf: (workItemId: string, viewer: Viewer) => Promise<WorkItemAskSubject | null>;
  // A repository's customer now (the conversation's is fixed at open).
  customerOfRepository: (repositoryId: string) => Promise<string | null>;
}

// "RQ-22 Fix login".
export function workItemAskName(
  subject: Pick<WorkItemAskSubject, 'displayNumber' | 'title'>,
): string {
  return `${subject.displayNumber} ${subject.title}`;
}

export function workItemAskTitle(subject: Pick<WorkItemAskSubject, 'displayNumber'>): string {
  return `Ask about ${subject.displayNumber}`;
}

// The kind's own lines: what the work item is, where it stood when the Ask opened, and that it is
// groomed here.
export function workItemPromptLines(subject: WorkItemAskSubject, workItemId: string): string {
  return [
    `You help a person act on ${subject.noun} ${subject.displayNumber} "${subject.title}" (work item id ${workItemId}), on its page in Rogo.`,
    `When the person opened you it was ${subject.status}; read it again before you say where it stands.`,
    'You read it, its intakes and its change requests through the Rogo tools you are given, and say what you found and where.',
    'A work item is groomed for as long as it lives: its text, its "Done when" lines, its projects and functional areas, its status and its order may all be changed. When the person wants a change, read the work item again, then offer it (edit_work_item, set_areas, set_status, order_after…); each one asks them first.',
  ].join('\n');
}

// Only with its code mounted.
export const WORK_ITEM_CODE_LINE =
  'The read-only checkouts below are the work item’s repositories at their default branch as committed in Rogo’s clone, for searching across their files with Grep and Glob.';

export function workItemAskSubjectOf(subject: WorkItemAskSubject, workItemId: string): AskSubject {
  return {
    name: workItemAskName(subject),
    title: workItemAskTitle(subject),
    promptLines: workItemPromptLines(subject, workItemId),
    codeLine: WORK_ITEM_CODE_LINE,
    intro: `The person opened you on ${subject.displayNumber}. Read it with explain_work_item, then wait: they ask.`,
    // The work item's number names the window without a read.
    ref: { workItemId, workItemRef: subject.displayNumber },
  };
}

export function workItemAskStart(deps: WorkItemAskStartDeps): AskStartKind {
  return {
    kind: 'work_item',
    hasSubject: true,
    subjectArg: 'workItemId',
    type: 'work_item',
    read: 'work.view',
    customerOf: async (start, _by, viewer) => {
      if (start.subjectId === undefined) return null;
      const subject = await deps.workItemOf(start.subjectId, viewer);
      return subject?.customerId ?? null;
    },
    subjectOf: async (workItemId, viewer) => {
      if (workItemId === undefined) return null;
      const subject = await deps.workItemOf(workItemId, viewer);
      return subject === null ? null : workItemAskSubjectOf(subject, workItemId);
    },
    codeOf: async (workItemId, customerId, viewer): Promise<WorkspaceNeed[]> => {
      const subject = workItemId === undefined ? null : await deps.workItemOf(workItemId, viewer);
      if (subject === null) return [];
      const needs: WorkspaceNeed[] = [];
      for (const repositoryId of subject.repositoryIds) {
        if ((await deps.customerOfRepository(repositoryId)) === customerId) {
          needs.push({ repositoryId });
        }
      }
      return needs;
    },
    runIdsOf: (workItemId) => (workItemId === undefined ? {} : { workItemId }),
  };
}
