// Where target chats are kept (_plans/target-chat-and-attachments.md, 3.1, 3.2): a conversation per
// row, the proposals the model made in it, and a person's decision on each proposed field. The
// store keeps what it is given; the engine checks a proposal against its target first.

import type { TargetChatState, TargetProposalOutcome } from '@rogo/api-schemas';

export interface StoredConversation {
  id: string;
  type: string;
  ref: unknown;
  customerId: string;
  // The person who opened it (`sub`): the one who may talk in it.
  openedBy: string;
  activityType: string;
  agentId: string;
  descriptor: unknown;
  descriptorVersion: number | null;
  sessionKey: string;
  state: TargetChatState;
  // Whether a hosted session holds it now; false before the first message and once parked.
  sessionOpen: boolean;
  createdAt: Date;
  lastActivityAt: Date;
  closedAt: Date | null;
}

export type NewConversation = Omit<
  StoredConversation,
  'state' | 'sessionOpen' | 'createdAt' | 'lastActivityAt' | 'closedAt'
>;

export interface StoredDecision {
  proposalId: string;
  field: string;
  outcome: TargetProposalOutcome;
  value: unknown;
  decidedBy: string;
  decidedAt: Date;
}

export interface StoredProposal {
  id: string;
  conversationId: string;
  changes: Record<string, unknown>;
  rationale: string;
  descriptorVersion: number | null;
  seen: Record<string, unknown>;
  createdAt: Date;
  decisions: StoredDecision[];
}

export type NewProposal = Omit<StoredProposal, 'createdAt' | 'decisions'>;

export interface TargetChatStore {
  create(conversation: NewConversation): Promise<StoredConversation>;
  get(id: string): Promise<StoredConversation | null>;
  setDescriptor(id: string, descriptor: unknown, version: number | null): Promise<void>;
  setSessionOpen(id: string, open: boolean): Promise<void>;
  touch(id: string, at: Date): Promise<void>;
  // Closes an open one; false when it was not open.
  close(id: string, at: Date): Promise<boolean>;
  // Open conversations, the oldest activity first.
  listOpen(limit: number): Promise<StoredConversation[]>;
  // Open conversations with no activity since `before`.
  idleBefore(before: Date, limit: number): Promise<string[]>;
  addProposal(proposal: NewProposal): Promise<StoredProposal>;
  proposal(id: string): Promise<StoredProposal | null>;
  // A conversation's proposals, oldest first, each with its decisions.
  proposals(conversationId: string): Promise<StoredProposal[]>;
  // One decision per proposal and field: the same outcome again is `same` (nothing written), a
  // different one `conflict`.
  decide(decision: StoredDecision): Promise<'written' | 'same' | 'conflict'>;
  takeLease(holder: string, ttlMs: number): Promise<boolean>;
  releaseLease(holder: string): Promise<void>;
}
