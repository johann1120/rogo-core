import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { AttachmentFile, AttachmentOwner, LinkedAttachmentFile } from './Attachments.port.js';

export interface AttachmentAccess {
  readable(customerId: string, ids: readonly string[], viewer: Viewer): Promise<AttachmentFile[]>;
  ofOwner(
    customerId: string,
    owner: AttachmentOwner,
    viewer: Viewer,
  ): Promise<LinkedAttachmentFile[] | null>;
}

export async function unreadableIds(
  access: AttachmentAccess,
  customerId: string,
  ids: readonly string[],
  viewer: Viewer,
): Promise<string[]> {
  if (ids.length === 0) return [];
  const files = await access.readable(customerId, ids, viewer);
  const readable = new Set(files.map((file) => file.id));
  return ids.filter((id) => !readable.has(id));
}

let implementation: AttachmentAccess | undefined;

export function registerAttachmentAccess(access: AttachmentAccess): void {
  implementation = access;
}

export function getAttachmentAccess(): AttachmentAccess {
  if (implementation === undefined) throw new Error('AttachmentAccess not wired');
  return implementation;
}

export function resetAttachmentAccess(): void {
  implementation = undefined;
}
