import type { TargetChatRefusal } from '@rogo/api-schemas';

import { ConversationRefusedError } from '../../../agent-execution/core/ports/Conversations.port.js';
import { DomainError } from '../../../shared/core/domain/errors.js';
import { AttachmentRefusedError } from '../ports/Attachments.port.js';

// Why target chat refused a call; the routes answer each with its own status.
export class TargetChatRefusedError extends DomainError {
  constructor(
    readonly refusal: TargetChatRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'TargetChatRefusedError';
  }
}

// The status each refusal is answered with, by target chat's routes and the base conversation's.
export const TARGET_CHAT_REFUSAL_STATUS: Record<TargetChatRefusal, number> = {
  NOT_FOUND: 404,
  UNKNOWN_TARGET: 400,
  INVALID_TARGET: 422,
  ACTIVITY_NOT_ALLOWED: 422,
  NO_AGENT: 422,
  NOT_OPENER: 403,
  CLOSED: 409,
  NOT_A_FIELD: 422,
  DECIDED_OTHERWISE: 409,
  FORBIDDEN: 403,
  UNAVAILABLE: 503,
};

// Target chat's own refusals, as the base conversation passes a purpose's on: its code and status
// unchanged (_plans/mvp-rework/02-base-conversation.md, A4). Anything else is rethrown as it is.
export async function asConversationRefusal<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof TargetChatRefusedError) {
      throw new ConversationRefusedError(
        error.refusal,
        error.message,
        TARGET_CHAT_REFUSAL_STATUS[error.refusal],
      );
    }
    if (error instanceof AttachmentRefusedError) {
      throw new ConversationRefusedError(`ATTACHMENT_${error.refusal}`, error.message, 422);
    }
    throw error;
  }
}
