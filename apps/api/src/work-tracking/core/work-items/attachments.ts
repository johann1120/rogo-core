// A work item's attached files (_plans/target-chat-and-attachments.md, 2.4; arch.attachments): what
// a save links — the ids it sends and every `![name](attachment:<id>)` its text names — and the
// problem the form shows when the links refuse it. The links are written by the store, in the
// save's own transaction; the browser never links.

import {
  ATTACHMENT_MAX_PER_OWNER,
  type WorkItemInput,
  type WorkItemProblem,
} from '@rogo/api-schemas';

import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { getAttachmentAccess, unreadableIds } from '../ports/AttachmentAccess.port.js';
import { filesNamedBy, getAttachments } from '../ports/Attachments.port.js';
import { WorkItemProblemsError } from './errors.js';
import type { AttachmentLinkRefusal, AttachmentPlan } from './ports/WorkItemStore.port.js';

export const WORK_ITEM_OWNER = 'work_item' as const;

// Sent ids → exactly those and the text's images; not sent → the text's images added, nothing
// unlinked. Undefined when there is nothing to write.
export function attachmentPlanOf(input: WorkItemInput): AttachmentPlan | undefined {
  const ids = filesNamedBy(input);
  if (input.attachmentIds !== undefined) return { ids, replace: true };
  return ids.length === 0 ? undefined : { ids, replace: false };
}

export function unreadableFileProblem(): WorkItemProblem {
  return {
    field: 'attachmentIds',
    message: 'An attached file is not one of the customer’s; remove it and attach it again.',
  };
}

export async function fileProblems(
  input: WorkItemInput,
  workItemId: string | null,
  viewer: Viewer,
): Promise<WorkItemProblem[]> {
  const named = attachmentPlanOf(input)?.ids ?? [];
  if (named.length === 0) return [];
  const held = new Set(workItemId === null ? [] : await attachmentIdsOf(workItemId));
  const added = named.filter((id) => !held.has(id));
  const unreadable = await unreadableIds(getAttachmentAccess(), input.customerId, added, viewer);
  return unreadable.length === 0 ? [] : [unreadableFileProblem()];
}

export function attachmentRefusalError(refusal: AttachmentLinkRefusal): WorkItemProblemsError {
  if ('missing' in refusal) return new WorkItemProblemsError([unreadableFileProblem()]);
  const message = `At most ${String(ATTACHMENT_MAX_PER_OWNER)} files can be attached.`;
  return new WorkItemProblemsError([{ field: 'attachmentIds', message }]);
}

// The ids of the work item's files, in the order they were attached.
export async function attachmentIdsOf(workItemId: string): Promise<string[]> {
  const files = await getAttachments().ofOwner({ kind: WORK_ITEM_OWNER, id: workItemId });
  return files.map((file) => file.id);
}
