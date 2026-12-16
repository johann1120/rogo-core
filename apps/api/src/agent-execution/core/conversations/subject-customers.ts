import type { Place } from '../../../shared/core/domain/permission.js';
import {
  type ConversationScope,
  type PurposeAccess,
  purposeById,
} from '../ports/ConversationPurposes.port.js';
import { getConversationStore } from '../ports/ConversationStore.port.js';

export function conversationPlace(
  access: PurposeAccess | undefined,
  scope: ConversationScope,
): Promise<Place | null> {
  if (access?.subjectPlace) return access.subjectPlace(scope);
  return Promise.resolve(scope.customerId ? { customerId: scope.customerId } : null);
}

export function conversationSubjectResolvers() {
  return {
    conversationId: async (id: string) => {
      const conversation = await getConversationStore().get(id);
      return conversation
        ? conversationPlace(purposeById(conversation.purpose)?.access, conversation)
        : null;
    },
  };
}
