import type { ProductSubjectRef } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import {
  type AttachmentAccess,
  unreadableIds,
} from '../../../work-tracking/core/ports/AttachmentAccess.port.js';
import type {
  AttachmentOwner,
  Attachments,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import type { WorkItemFiles } from '../../../work-tracking/core/ports/WorkItemFiles.port.js';
import { ProductError } from '../subjects/errors.js';

export type FileSubject = ProductSubjectRef | { readonly kind: 'work_item'; readonly id: string };

export interface OwnerFiles {
  ofOwner: Attachments['ofOwner'];
  link: Attachments['link'];
  unlink(customerId: string, owner: AttachmentOwner, ids?: readonly string[]): Promise<void>;
}

export function ownerFiles(
  attachments: Pick<Attachments, 'ofOwner' | 'link' | 'unlink'>,
  workItems: () => WorkItemFiles,
): OwnerFiles {
  return {
    ofOwner: (owner) => attachments.ofOwner(owner),
    link: (customerId, owner, ids) =>
      owner.kind === 'work_item'
        ? workItems().link(customerId, owner.id, ids)
        : attachments.link(customerId, owner, ids),
    unlink: async (customerId, owner, ids) => {
      if (owner.kind !== 'work_item') {
        await attachments.unlink(owner, ids);
        return;
      }
      const held = await attachments.ofOwner(owner);
      await workItems().unlink(customerId, owner.id, ids ?? held.map((file) => file.id));
    },
  };
}

export async function requireReadableFile(
  access: AttachmentAccess,
  customerId: string,
  fileId: string,
  viewer: Viewer,
): Promise<void> {
  const unreadable = await unreadableIds(access, customerId, [fileId], viewer);
  if (unreadable.length > 0) throw new ProductError('NOT_FOUND', 'Attachment not found');
}
