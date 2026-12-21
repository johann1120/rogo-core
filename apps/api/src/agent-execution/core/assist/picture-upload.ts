import { getLogger } from '../../../logger.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import {
  type AttachmentOwner,
  type Attachments,
  type AttachmentUpload,
  getAttachments,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import type { ConversationView } from '../ports/Conversations.port.js';

type PictureAttachments = Pick<Attachments, 'upload' | 'link' | 'unlink'>;
export interface PictureStorage {
  emit: (sessionKey: string, name: string, payload: unknown) => Promise<void>;
  attachments?: () => PictureAttachments;
}
export function storedPicture(
  conversation: ConversationView,
  customerId: string,
  deps: PictureStorage,
  ownerOf: (id: string) => AttachmentOwner,
) {
  return async (
    caller: PersonActor,
    input: Omit<AttachmentUpload, 'customerId'>,
    event: string,
    fields: Record<string, string>,
  ) => {
    const attachments = (deps.attachments ?? getAttachments)();
    const file = await attachments.upload(caller, { customerId, ...input });
    const owner = ownerOf(file.id);
    await attachments.link(customerId, owner, [file.id]);
    try {
      await deps.emit(conversation.sessionKey, event, { fileId: file.id, ...fields });
    } catch (error) {
      await attachments.unlink(owner, [file.id]).catch((unlinkError: unknown) => {
        getLogger().warn(
          { conversationId: conversation.id, err: unlinkError },
          'conversation.picture_unlink_failed',
        );
      });
      throw error;
    }
    return file.id;
  };
}
export type ShowPicture = ReturnType<typeof storedPicture>;
