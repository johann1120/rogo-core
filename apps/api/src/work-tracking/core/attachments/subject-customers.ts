import type { AttachmentOwnerKind } from '@rogo/api-schemas';
import type { Place } from '../../../shared/core/domain/permission.js';
import { getAttachments } from '../ports/Attachments.port.js';

const args = {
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
} satisfies Record<AttachmentOwnerKind, string>;

const PRIVATE_OWNERS: ReadonlySet<AttachmentOwnerKind> = new Set([
  'site_conversation',
  'site_message',
  'site_agent_file',
]);

export function attachmentSubjectResolvers(
  subjects: () => { placeOf(name: string, id: string): Promise<Place | null> },
) {
  async function ownerOf(id: string): Promise<Place | null> {
    const files = getAttachments();
    const file = await files.get(id);
    if (!file) return null;
    const linked = await files.ownersOf(id);
    const owners = linked.filter((owner) => !PRIVATE_OWNERS.has(owner.kind));
    if (linked.length > 0 && owners.length === 0) return null;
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
