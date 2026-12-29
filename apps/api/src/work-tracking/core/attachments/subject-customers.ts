import type { AttachmentOwnerKind } from '@rogo/api-schemas';
import type { Place } from '../../../shared/core/domain/permission.js';
import { getAttachments } from '../ports/Attachments.port.js';

const args: Record<AttachmentOwnerKind, string> = {
  work_item: 'workItemId',
  target_chat: 'conversationId',
  ask_conversation: 'conversationId',
  product: 'productId',
  project: 'projectId',
  feature: 'featureId',
  area: 'areaId',
  idea: 'ideaId',
  description_revision: 'descriptionRevisionId',
  site_conversation: 'conversationId',
  site_message: 'conversationId',
  site_agent_file: 'conversationId',
  work_item_proposal: 'workProposalId',
  plan_check: 'planCheckId',
  change_request: 'changeRequestId',
};

export function ownerArgument(kind: AttachmentOwnerKind): string {
  // eslint-disable-next-line security/detect-object-injection -- kind is a closed union
  return args[kind];
}

const PRIVATE_OWNERS: ReadonlySet<AttachmentOwnerKind> = new Set([
  'site_conversation',
  'site_message',
  'site_agent_file',
]);

const HOLDING_OWNERS: ReadonlySet<AttachmentOwnerKind> = new Set([
  'work_item_proposal',
  'plan_check',
]);

export function attachmentSubjectResolvers(
  subjects: () => { placeOf(name: string, id: string): Promise<Place | null> },
) {
  async function ownerOf(id: string): Promise<Place | null> {
    const files = getAttachments();
    const file = await files.get(id);
    if (!file) return null;
    const linked = await files.ownersOf(id);
    const shared = linked.filter((owner) => !PRIVATE_OWNERS.has(owner.kind));
    if (linked.length > 0 && shared.length === 0) return null;
    const kept = shared.filter((owner) => !HOLDING_OWNERS.has(owner.kind));
    const owners = kept.length > 0 ? kept : shared;
    let place: Place | undefined;
    let multiple = false;
    for (const owner of owners) {
      const current = await subjects().placeOf(args[owner.kind], owner.id);
      if (current?.customerId !== file.customerId) return null;
      if (place && (place.productId !== current.productId || place.projectId !== current.projectId))
        multiple = true;
      place = current;
    }
    return multiple || !place ? { customerId: file.customerId } : place;
  }
  return { attachmentId: ownerOf, fileId: ownerOf, attachmentIds: ownerOf, fileIds: ownerOf };
}
