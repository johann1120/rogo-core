// The conversations about runs (_plans/cr-retro/run-analysis-service.md, 7.2).

import type { Conversation, NewConversation } from '../domain/conversation.js';

export interface ConversationStore {
  create(conversation: NewConversation): Promise<Conversation>;
  get(conversationId: string): Promise<Conversation | null>;
  // open → closed once; false when it was closed already.
  close(conversationId: string): Promise<boolean>;
  listOpen(limit: number): Promise<Conversation[]>;
}
