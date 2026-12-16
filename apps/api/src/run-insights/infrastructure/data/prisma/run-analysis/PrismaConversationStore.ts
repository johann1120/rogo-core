// ConversationStore on Postgres (_plans/cr-retro/run-analysis-service.md, 7.2).

import type { PrismaClient, RunAnalysisConversation } from '@prisma/client';

import type { Asker } from '../../../../core/run-analysis/domain/asker.js';
import type {
  Conversation,
  ConversationState,
  NewConversation,
} from '../../../../core/run-analysis/domain/conversation.js';
import type { ConversationStore } from '../../../../core/run-analysis/ports/ConversationStore.port.js';

function conversationOf(row: RunAnalysisConversation): Conversation {
  return {
    id: row.id,
    asker: row.asker as unknown as Asker,
    customerId: row.customerId,
    changeRequestId: row.changeRequestId,
    recordIds: Array.isArray(row.recordIds)
      ? row.recordIds.filter((v): v is string => typeof v === 'string')
      : [],
    sessionKey: row.sessionKey,
    agentId: row.agentId,
    primer: row.primer,
    state: row.state as ConversationState,
    createdAt: row.createdAt,
    closedAt: row.closedAt,
  };
}

export class PrismaConversationStore implements ConversationStore {
  constructor(private readonly prisma: PrismaClient) {}

  async create(conversation: NewConversation): Promise<Conversation> {
    const row = await this.prisma.runAnalysisConversation.create({
      data: {
        id: conversation.id,
        askerKind: conversation.asker.kind,
        asker: { ...conversation.asker },
        customerId: conversation.customerId,
        changeRequestId: conversation.changeRequestId,
        recordIds: conversation.recordIds,
        sessionKey: conversation.sessionKey,
        agentId: conversation.agentId,
        primer: conversation.primer,
        state: 'open',
      },
    });
    return conversationOf(row);
  }

  async get(conversationId: string): Promise<Conversation | null> {
    const row = await this.prisma.runAnalysisConversation.findUnique({
      where: { id: conversationId },
    });
    return row === null ? null : conversationOf(row);
  }

  async close(conversationId: string): Promise<boolean> {
    const { count } = await this.prisma.runAnalysisConversation.updateMany({
      where: { id: conversationId, state: 'open' },
      data: { state: 'closed', closedAt: new Date() },
    });
    return count > 0;
  }

  async listOpen(limit: number): Promise<Conversation[]> {
    const rows = await this.prisma.runAnalysisConversation.findMany({
      where: { state: 'open' },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    return rows.map((row) => conversationOf(row));
  }
}
