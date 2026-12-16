// The conversation store in memory, as the Prisma adapter behaves.

import type { Conversation, NewConversation } from '../../domain/conversation.js';
import type { ConversationStore } from '../ConversationStore.port.js';

export class InMemoryConversationStore implements ConversationStore {
  readonly conversations = new Map<string, Conversation>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  create(conversation: NewConversation): Promise<Conversation> {
    const created: Conversation = {
      ...structuredClone(conversation),
      state: 'open',
      createdAt: this.now(),
      closedAt: null,
    };
    this.conversations.set(created.id, created);
    return Promise.resolve(structuredClone(created));
  }

  get(conversationId: string): Promise<Conversation | null> {
    const found = this.conversations.get(conversationId);
    return Promise.resolve(found === undefined ? null : structuredClone(found));
  }

  close(conversationId: string): Promise<boolean> {
    const found = this.conversations.get(conversationId);
    if (found?.state !== 'open') return Promise.resolve(false);
    this.conversations.set(conversationId, { ...found, state: 'closed', closedAt: this.now() });
    return Promise.resolve(true);
  }

  listOpen(limit: number): Promise<Conversation[]> {
    return Promise.resolve(
      [...this.conversations.values()]
        .filter((c) => c.state === 'open')
        .slice(0, limit)
        .map((c) => structuredClone(c)),
    );
  }
}
