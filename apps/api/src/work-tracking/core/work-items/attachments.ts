// A work item's attached files (_plans/target-chat-and-attachments.md, 2.4; arch.attachments): what
// a save links — the ids it sends and every `![name](attachment:<id>)` its text names — and the
// problem the form shows when the links refuse it. The links are written by the store, in the
// save's own transaction; the browser never links.

import { ATTACHMENT_MAX_PER_OWNER, attachmentRefsIn, type WorkItemInput } from '@rogo/api-schemas';

import { getAttachments } from '../ports/Attachments.port.js';
import { WorkItemProblemsError } from './errors.js';
import type { AttachmentLinkRefusal, AttachmentPlan } from './ports/WorkItemStore.port.js';

export const WORK_ITEM_OWNER = 'work_item' as const;

// Every text the input carries: the description, "Done when" and the kind's own.
function textsOf(input: WorkItemInput): string[] {
  return Object.values(input).filter((value): value is string => typeof value === 'string');
}

// Sent ids → exactly those and the text's images; not sent → the text's images added, nothing
// unlinked. Undefined when there is nothing to write.
export function attachmentPlanOf(input: WorkItemInput): AttachmentPlan | undefined {
  const refs = textsOf(input).flatMap((text) => attachmentRefsIn(text));
  if (input.attachmentIds === undefined) {
    return refs.length === 0 ? undefined : { ids: [...new Set(refs)], replace: false };
  }
  return { ids: [...new Set([...input.attachmentIds, ...refs])], replace: true };
}

export function attachmentRefusalError(refusal: AttachmentLinkRefusal): WorkItemProblemsError {
  const message =
    'missing' in refusal
      ? 'An attached file is not one of the customer’s; remove it and attach it again.'
      : `At most ${String(ATTACHMENT_MAX_PER_OWNER)} files can be attached.`;
  return new WorkItemProblemsError([{ field: 'attachmentIds', message }]);
}

// The ids of the work item's files, in the order they were attached.
export async function attachmentIdsOf(workItemId: string): Promise<string[]> {
  const files = await getAttachments().ofOwner({ kind: WORK_ITEM_OWNER, id: workItemId });
  return files.map((file) => file.id);
}
