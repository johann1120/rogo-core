// A conversation about runs as a purpose of the base conversation
// (_plans/mvp-rework/03-move-chats-onto-base.md, step 4): what it adds to the base. The base owns
// the question's path — check, echo, received, delivery, a background re-open — and the run
// conversation plugs in what is its own:
//
// - its record (`find`, from the run-analysis store) and today's access (the asker's customer is
//   checked by `RunConversations.tell`, the one way a question comes in);
// - `context`: the analysis the question is recorded as — a message without one is refused, so a
//   question never reaches the session without the analysis its turn answers;
// - `accept`: that analysis put on the turn map (the FIFO of turns still to end);
// - the turn's text (the question), queued behind the turn in progress (`defaultPriority: 'next'`);
// - `reopen`: the turn map rebuilt from what is still running, then the session opened with the
//   first message;
// - its event `turn.owner { analysisId | null }`: whose answer the next turn is, so the page can
//   put streamed text under its follow-up, after a reload too;
// - `onClosed`: the record closed, what was running failed, the checkouts released.
//
// The join rule stays `registerSessionJoinRule('run-analysis', …)`, as today.

import { z } from 'zod';

import type {
  ConversationPurpose,
  PurposeAccess,
} from '../../../../agent-execution/core/ports/ConversationPurposes.port.js';
import type { ConversationView } from '../../../../agent-execution/core/ports/Conversations.port.js';
import type { SessionHost } from '../../../../agent-execution/core/ports/SessionHost.port.js';
import { askerId } from '../domain/asker.js';

import {
  RUN_ANALYSIS_SESSION_FEATURE,
  RUN_CONVERSATION_PURPOSE,
  type RunConversations,
  TURN_OWNER_EVENT,
} from './RunConversations.js';

// What a question carries: the analysis it is recorded as.
export interface RunConversationContext {
  analysisId: string;
}

const contextSchema: z.ZodType<RunConversationContext> = z.object({
  analysisId: z.string().min(1).max(64),
});

// 12's purpose rules (A2): a Requester opens (an operator's conversation of no customer needs
// `rogo.view`) and asks; a Viewer of CRs reads and joins (while open: the join rule's test). A
// System's, a step's or a service's question is `RunConversations.tell`'s to check.
export const RUN_CONVERSATION_ACCESS: PurposeAccess = {
  open: (scope) => (scope.customerId === null ? 'rogo.view' : 'work.edit'),
  read: 'cr.view',
  write: 'work.edit',
  join: 'cr.view',
  others: null,
};

export function buildRunConversationPurpose(
  conversations: RunConversations,
  host: () => SessionHost,
): ConversationPurpose<RunConversationContext> {
  return {
    id: RUN_CONVERSATION_PURPOSE,
    keyPrefix: RUN_ANALYSIS_SESSION_FEATURE,

    async find(id: string): Promise<ConversationView | null> {
      const conversation = await conversations.get(id);
      if (conversation === null) return null;
      return {
        id: conversation.id,
        purpose: RUN_CONVERSATION_PURPOSE,
        type: 'run_record',
        ref: { recordIds: conversation.recordIds, changeRequestId: conversation.changeRequestId },
        customerId: conversation.customerId,
        openedBy: askerId(conversation.asker),
        state: conversation.state,
        sessionKey: conversation.sessionKey,
        live: host().isOpen(conversation.sessionKey),
      };
    },

    access: RUN_CONVERSATION_ACCESS,

    contextSchema,
    defaultPriority: 'next',

    async accept(conv, input) {
      const analysisId = input.context?.analysisId;
      // The schema requires it; a message with no context at all comes here without one.
      if (analysisId === undefined) throw new Error('a question names its analysis');
      await conversations.queued(conv.id, analysisId);
    },

    turnText: (_conv, input) => Promise.resolve(input.text),

    reopen: (conv, firstMessage) => conversations.reopen(conv.id, firstMessage),

    events: { [TURN_OWNER_EVENT]: z.object({ analysisId: z.string().nullable() }) },

    onClosed: (conv) => conversations.closed(conv.id),
  };
}
