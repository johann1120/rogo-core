// A conversation about runs (_plans/cr-retro/run-analysis-service.md, 7.2): a hosted session a
// person asks questions in, each told question an analysis of its own.

import type { Asker } from './asker.js';

export type ConversationState = 'open' | 'closed';

export interface Conversation {
  id: string;
  asker: Asker;
  customerId: string | null;
  changeRequestId: string | null;
  recordIds: string[];
  sessionKey: string;
  agentId: string | null;
  primer: string | null;
  state: ConversationState;
  createdAt: Date;
  closedAt: Date | null;
}

export type NewConversation = Omit<Conversation, 'createdAt' | 'closedAt' | 'state'>;
