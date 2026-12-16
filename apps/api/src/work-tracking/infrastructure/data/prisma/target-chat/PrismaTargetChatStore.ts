// Target chats in Postgres (_plans/target-chat-and-attachments.md, 3.1, 3.2): a conversation per
// row, its proposals in the order they were made, one decision per proposal and field — the
// primary key makes a second, different decision a conflict. The injected shared lease helper
// holds both the shared and legacy lease during the expansion release.
//
// The conversations table is the base conversation's (`agent_execution.conversations`,
// _plans/mvp-rework/02-base-conversation.md, A1), shared by every purpose: every query here
// filters `purpose: 'target_chat'` and `create` writes it, so the sweep and `/api/target-chats/:id`
// never touch another purpose's row. Proposals, decisions and settings stay in `target_chat`.

import type {
  Conversation,
  Prisma,
  PrismaClient,
  TargetChatDecision,
  TargetChatProposal,
} from '@prisma/client';
import type { TargetChatState, TargetProposalOutcome } from '@rogo/api-schemas';
import type { ISweepLeases } from '../../../../../shared/core/ports/SweepLeases.port.js';
import { TARGET_CHAT_PURPOSE } from '../../../../core/target-chat/feature.js';
import type {
  NewConversation,
  NewProposal,
  StoredConversation,
  StoredDecision,
  StoredProposal,
  TargetChatStore,
} from '../../../../core/target-chat/ports/TargetChatStore.port.js';

const LEASE_KEY = 'sweep_lease';

// A query on the shared conversations table, narrowed to target chat's rows.
const mine = (where: Prisma.ConversationWhereInput): Prisma.ConversationWhereInput => ({
  ...where,
  purpose: TARGET_CHAT_PURPOSE,
});

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

// Only target chat's rows are read here, and target chat always writes these columns; the base
// table lets other purposes leave them null.
function required<T>(value: T | null, id: string, column: string): T {
  if (value === null) throw new Error(`target chat ${id} has no ${column}`);
  return value;
}

function conversationOf(row: Conversation): StoredConversation {
  return {
    id: row.id,
    type: row.type,
    ref: row.ref,
    customerId: required(row.customerId, row.id, 'customer_id'),
    openedBy: required(row.openedBy, row.id, 'opened_by'),
    activityType: required(row.activityType, row.id, 'activity_type'),
    agentId: required(row.agentId, row.id, 'agent_id'),
    descriptor: row.descriptor,
    descriptorVersion: row.descriptorVersion,
    sessionKey: required(row.sessionKey, row.id, 'session_key'),
    state: row.state as TargetChatState,
    sessionOpen: row.sessionOpen,
    createdAt: row.createdAt,
    lastActivityAt: row.lastActivityAt,
    closedAt: row.closedAt,
  };
}

function decisionOf(row: TargetChatDecision): StoredDecision {
  return {
    proposalId: row.proposalId,
    field: row.field,
    outcome: row.outcome as TargetProposalOutcome,
    value: row.value,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt,
  };
}

function proposalOf(row: TargetChatProposal & { decisions: TargetChatDecision[] }): StoredProposal {
  return {
    id: row.id,
    conversationId: row.conversationId,
    changes: row.changes as Record<string, unknown>,
    rationale: row.rationale,
    descriptorVersion: row.descriptorVersion,
    seen: row.seen as Record<string, unknown>,
    createdAt: row.createdAt,
    decisions: row.decisions
      .toSorted((a, b) => a.decidedAt.getTime() - b.decidedAt.getTime())
      .map((d) => decisionOf(d)),
  };
}

export class PrismaTargetChatStore implements TargetChatStore {
  private readonly leaseKey: string;

  // `leaseKey` lets a contract suite take its own lease beside the running api's.
  constructor(
    private readonly prisma: PrismaClient,
    private readonly leases: ISweepLeases,
    options: { leaseKey?: string } = {},
  ) {
    this.leaseKey = options.leaseKey ?? LEASE_KEY;
  }

  async create(conversation: NewConversation): Promise<StoredConversation> {
    const row = await this.prisma.conversation.create({
      data: {
        id: conversation.id,
        purpose: TARGET_CHAT_PURPOSE,
        type: conversation.type,
        ref: json(conversation.ref),
        customerId: conversation.customerId,
        openedBy: conversation.openedBy,
        activityType: conversation.activityType,
        agentId: conversation.agentId,
        ...(conversation.descriptor !== null && { descriptor: json(conversation.descriptor) }),
        descriptorVersion: conversation.descriptorVersion,
        sessionKey: conversation.sessionKey,
      },
    });
    return conversationOf(row);
  }

  async get(id: string): Promise<StoredConversation | null> {
    const row = await this.prisma.conversation.findFirst({ where: mine({ id }) });
    return row === null ? null : conversationOf(row);
  }

  async setDescriptor(id: string, descriptor: unknown, version: number | null): Promise<void> {
    await this.prisma.conversation.updateMany({
      where: mine({ id }),
      data: { descriptor: json(descriptor), descriptorVersion: version },
    });
  }

  async setSessionOpen(id: string, open: boolean): Promise<void> {
    await this.prisma.conversation.updateMany({
      where: mine({ id }),
      data: { sessionOpen: open },
    });
  }

  async touch(id: string, at: Date): Promise<void> {
    await this.prisma.conversation.updateMany({
      where: mine({ id }),
      data: { lastActivityAt: at },
    });
  }

  async close(id: string, at: Date): Promise<boolean> {
    const { count } = await this.prisma.conversation.updateMany({
      where: mine({ id, state: 'open' }),
      data: { state: 'closed', sessionOpen: false, closedAt: at },
    });
    return count > 0;
  }

  async listOpen(limit: number): Promise<StoredConversation[]> {
    const rows = await this.prisma.conversation.findMany({
      where: mine({ state: 'open' }),
      orderBy: { lastActivityAt: 'asc' },
      take: limit,
    });
    return rows.map((row) => conversationOf(row));
  }

  async idleBefore(before: Date, limit: number): Promise<string[]> {
    const rows = await this.prisma.conversation.findMany({
      where: mine({ state: 'open', lastActivityAt: { lt: before } }),
      orderBy: { lastActivityAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async addProposal(proposal: NewProposal): Promise<StoredProposal> {
    const row = await this.prisma.targetChatProposal.create({
      data: {
        id: proposal.id,
        conversationId: proposal.conversationId,
        changes: json(proposal.changes),
        rationale: proposal.rationale,
        descriptorVersion: proposal.descriptorVersion,
        seen: json(proposal.seen),
      },
      include: { decisions: true },
    });
    return proposalOf(row);
  }

  async proposal(id: string): Promise<StoredProposal | null> {
    const row = await this.prisma.targetChatProposal.findUnique({
      where: { id },
      include: { decisions: true },
    });
    return row === null ? null : proposalOf(row);
  }

  async proposals(conversationId: string): Promise<StoredProposal[]> {
    const rows = await this.prisma.targetChatProposal.findMany({
      where: { conversationId },
      orderBy: { seq: 'asc' },
      include: { decisions: true },
    });
    return rows.map((row) => proposalOf(row));
  }

  async decide(decision: StoredDecision): Promise<'written' | 'same' | 'conflict'> {
    const inserted = await this.prisma.targetChatDecision.createMany({
      data: [
        {
          proposalId: decision.proposalId,
          field: decision.field,
          outcome: decision.outcome,
          ...(decision.value !== null && { value: json(decision.value) }),
          decidedBy: decision.decidedBy,
          decidedAt: decision.decidedAt,
        },
      ],
      skipDuplicates: true,
    });
    if (inserted.count > 0) return 'written';
    const held = await this.prisma.targetChatDecision.findUnique({
      where: { proposalId_field: { proposalId: decision.proposalId, field: decision.field } },
    });
    return held?.outcome === decision.outcome ? 'same' : 'conflict';
  }

  takeLease(holder: string, ttlMs: number): Promise<boolean> {
    return this.leases.acquire(
      `work_tracking.target_chat_settings:${this.leaseKey}`,
      holder,
      ttlMs,
    );
  }

  releaseLease(holder: string): Promise<void> {
    return this.leases.release(`work_tracking.target_chat_settings:${this.leaseKey}`, holder);
  }
}
