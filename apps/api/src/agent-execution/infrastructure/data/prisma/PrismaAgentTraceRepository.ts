// Prisma-backed IAgentTraceRepository over the agent_turns and model_requests
// tables. Turns arrive already redacted (G7) + flagged (G5); this only
// persists/reads/sweeps.

import type { ModelRequest as ModelRequestDbRow, Prisma, PrismaClient } from '@prisma/client';
import {
  type FeatureRunOwner,
  featureOwner,
} from '../../../../change-requests/core/domain/run-owner.js';
import { recordedAttemptIdsIn } from '../../../../change-requests/infrastructure/data/prisma/PrismaCrStoreAttempts.js';
import type { CapturedToolCall, RequestCostSource } from '../../../core/domain/agent.js';
import type {
  AgentTurnFlag,
  AgentTurnRow,
  OwnedAgentTurnRow,
  OwnedModelRequestRow,
} from '../../../core/domain/agent-trace.js';
import { TURN_HOLD_MS } from '../../../core/domain/agent-turn-retention.js';
import {
  type IAgentTraceRepository,
  type RecordAgentTurnsInput,
  type RecordedAgentSession,
  type RecordModelRequestsInput,
  type TraceOwnerInput,
  traceOwnerOf,
} from '../../../core/ports/AgentTraceRepository.port.js';

// The owner columns a row is written with. A CR run's row is written exactly
// as before the owner existed: its activity and its CR, nothing else.
function ownerColumns(
  input: TraceOwnerInput,
):
  | { activityRecordId: string; changeRequestId: string }
  | { ownerFeature: string; ownerId: string; customerId: string } {
  const owner = traceOwnerOf(input);
  return owner.kind === 'activity'
    ? { activityRecordId: owner.activityRecordId, changeRequestId: owner.changeRequestId }
    : { ownerFeature: owner.feature, ownerId: owner.id, customerId: owner.customerId };
}

// The owner a row read by (feature, id) belongs to. The CHECKs make a feature
// owner whole, so a missing customer is a row no migration allowed.
function ownerOfRow(feature: string, id: string, customerId: string | null): FeatureRunOwner {
  if (customerId === null) {
    throw new Error(`trace row of ${feature}:${id} has no customer — the owner CHECK was bypassed`);
  }
  return featureOwner(feature, id, customerId);
}

interface AgentTurnDbRow {
  id: string;
  agentSessionId: string;
  activityRecordId: string;
  changeRequestId: string;
  correlationId: string | null;
  turnIndex: number;
  role: string;
  text: string | null;
  textBytes: number;
  toolCalls: Prisma.JsonValue;
  tokensInput: number;
  tokensOutput: number;
  flags: Prisma.JsonValue;
  startedAt: Date;
  endedAt: Date;
}

function mapRow(r: AgentTurnDbRow): AgentTurnRow {
  return {
    id: r.id,
    agentSessionId: r.agentSessionId,
    activityRecordId: r.activityRecordId,
    changeRequestId: r.changeRequestId,
    ...turnFields(r),
  };
}

function turnFields(
  r: Omit<AgentTurnDbRow, 'id' | 'agentSessionId' | 'activityRecordId' | 'changeRequestId'>,
): Omit<AgentTurnRow, 'id' | 'agentSessionId' | 'activityRecordId' | 'changeRequestId'> {
  return {
    correlationId: r.correlationId,
    turnIndex: r.turnIndex,
    role: r.role,
    text: r.text,
    textBytes: r.textBytes,
    toolCalls: r.toolCalls as unknown as CapturedToolCall[],
    tokensInput: r.tokensInput,
    tokensOutput: r.tokensOutput,
    flags: r.flags as unknown as AgentTurnFlag[],
    startedAt: r.startedAt.toISOString(),
    endedAt: r.endedAt.toISOString(),
  };
}

const SESSION_SELECT = {
  id: true,
  harness: true,
  providerSessionId: true,
  transcriptFiles: true,
  endedAt: true,
} as const;

function recordedOf(row: {
  id: string;
  harness: string | null;
  providerSessionId: string | null;
  transcriptFiles: unknown;
  endedAt: Date | null;
}): RecordedAgentSession {
  const files = Array.isArray(row.transcriptFiles) ? (row.transcriptFiles as unknown[]) : [];
  return {
    id: row.id,
    harness: row.harness,
    providerSessionId: row.providerSessionId,
    transcriptFiles: files.filter((file): file is string => typeof file === 'string'),
    endedAt: row.endedAt,
  };
}

export class PrismaAgentTraceRepository implements IAgentTraceRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async recordTurns(input: RecordAgentTurnsInput): Promise<void> {
    if (input.turns.length === 0) return;
    const owner = ownerColumns(input);
    await this.prisma.agentTurn.createMany({
      data: input.turns.map((t) => ({
        agentSessionId: input.agentSessionId,
        ...owner,
        correlationId: input.correlationId,
        turnIndex: t.index,
        role: 'assistant',
        text: t.text ?? null,
        textBytes: t.textBytes,
        toolCalls: t.toolCalls as unknown as Prisma.InputJsonValue,
        tokensInput: t.usage?.inputTokens ?? 0,
        tokensOutput: t.usage?.outputTokens ?? 0,
        flags: t.flags as unknown as Prisma.InputJsonValue,
        startedAt: new Date(t.startedAt),
        endedAt: new Date(t.endedAt),
      })),
    });
  }

  async recordRequests(input: RecordModelRequestsInput): Promise<void> {
    if (input.requests.length === 0) return;
    const owner = ownerColumns(input);
    const modelEntryId = input.modelEntryId ?? null;
    await this.prisma.modelRequest.createMany({
      data: input.requests.map((r) => ({
        agentSessionId: input.agentSessionId,
        ...owner,
        requestIndex: r.index,
        promptIndex: r.prompt,
        provider: r.provider,
        model: r.model,
        answeredModel: r.answeredModel,
        // Each request's own entry when the run failed over (D7).
        modelEntryId: r.modelEntryId ?? modelEntryId,
        // The version its entry's preset was on when the run started (D8).
        presetVersion: r.presetVersion ?? null,
        responseId: r.responseId,
        stopReason: r.stopReason,
        tokensUncachedInput: r.uncachedInputTokens,
        tokensCachedInput: r.cachedInputTokens,
        tokensOutput: r.outputTokens,
        toolCalls: r.toolCalls,
        retries: r.retries,
        // No recorded start stays NULL, never an epoch (CR-15).
        startedAt: r.startedAt === null ? null : new Date(r.startedAt),
        firstTokenAt: r.firstTokenAt === null ? null : new Date(r.firstTokenAt),
        endedAt: r.endedAt === null ? null : new Date(r.endedAt),
        error: r.error,
        // Absent = never priced: NULL, never 0 (pipeline-efficiency #15).
        costUsd: r.costUsd ?? null,
        costSource: r.costSource ?? null,
      })),
    });
  }

  async listTurnsForActivity(activityRecordId: string): Promise<AgentTurnRow[]> {
    const rows = await this.prisma.agentTurn.findMany({
      where: { activityRecordId },
      orderBy: { turnIndex: 'asc' },
    });
    return rows.map((r) => mapRow(r as unknown as AgentTurnDbRow));
  }

  async latestSessionOfActivity(activityRecordId: string): Promise<RecordedAgentSession | null> {
    const row = await this.prisma.agentSession.findFirst({
      where: { activityRecordId, providerSessionId: { not: null } },
      orderBy: { startedAt: 'desc' },
      select: SESSION_SELECT,
    });
    return row === null ? null : recordedOf(row);
  }

  async sessionsOfActivity(activityRecordId: string): Promise<RecordedAgentSession[]> {
    const rows = await this.prisma.agentSession.findMany({
      where: { activityRecordId },
      orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
      select: SESSION_SELECT,
    });
    return rows.map((row) => recordedOf(row));
  }

  async listTurnsForCr(changeRequestId: string, limit: number): Promise<AgentTurnRow[]> {
    const rows = await this.prisma.agentTurn.findMany({
      where: { changeRequestId },
      orderBy: [{ createdAt: 'asc' }, { turnIndex: 'asc' }],
      take: limit,
    });
    return rows.map((r) => mapRow(r as unknown as AgentTurnDbRow));
  }

  async listTurnsByOwner(feature: string, id: string): Promise<OwnedAgentTurnRow[]> {
    const rows = await this.prisma.agentTurn.findMany({
      where: { ownerFeature: feature, ownerId: id },
      orderBy: [{ createdAt: 'asc' }, { turnIndex: 'asc' }],
    });
    return rows.map((r) => ({
      id: r.id,
      agentSessionId: r.agentSessionId,
      owner: ownerOfRow(feature, id, r.customerId),
      ...turnFields(r),
    }));
  }

  async listRequestsByOwner(feature: string, id: string): Promise<OwnedModelRequestRow[]> {
    const rows = await this.prisma.modelRequest.findMany({
      where: { ownerFeature: feature, ownerId: id },
      // Session then index: a request with no recorded start keeps its place.
      orderBy: [{ agentSessionId: 'asc' }, { requestIndex: 'asc' }],
    });
    return rows.map((r) => ({
      id: r.id,
      agentSessionId: r.agentSessionId,
      owner: ownerOfRow(feature, id, r.customerId),
      ...requestOf(r),
    }));
  }

  // `agentTurnExpires` (core/domain/agent-turn-retention.ts), as SQL, in two passes: first every
  // expired turn whose expiry names no attempt (none, past the hard limit, or captured), then — of
  // those left, each with its attempt — every one whose attempt is not of a change request the run
  // recording keeps, asked of the CR store (`recordedAttemptIdsIn`, one-cr-store 10.1). A capture
  // made between the passes keeps its turns to the next sweep.
  async deleteOlderThan(before: Date): Promise<number> {
    const hardLimit = new Date(before.getTime() - TURN_HOLD_MS);
    const unheld = await this.prisma.$executeRaw`
      DELETE FROM agent_execution.agent_turns t
      WHERE t.created_at < ${before}
        AND (
          t.activity_record_id IS NULL
          OR t.created_at < ${hardLimit}
          OR EXISTS (
            SELECT 1 FROM run_insights.attempt_captures c
            WHERE c.activity_record_id = t.activity_record_id AND c.state = 'final')
        )`;
    const held = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT t.activity_record_id::text AS id
        FROM agent_execution.agent_turns t
       WHERE t.created_at < ${before} AND t.activity_record_id IS NOT NULL`;
    if (held.length === 0) return unheld;
    const recorded = await recordedAttemptIdsIn(
      this.prisma,
      held.map((row) => row.id),
    );
    const unrecorded = await this.prisma.$executeRaw`
      DELETE FROM agent_execution.agent_turns t
      WHERE t.created_at < ${before}
        AND t.activity_record_id IS NOT NULL
        AND NOT (t.activity_record_id = ANY(${recorded}::uuid[]))`;
    return unheld + unrecorded;
  }
}

// A `model_requests` row back as the request the harness reported, priced.
// The inverse of `recordRequests`' mapping.
function requestOf(
  r: ModelRequestDbRow,
): Omit<OwnedModelRequestRow, 'id' | 'agentSessionId' | 'owner'> {
  return {
    index: r.requestIndex,
    prompt: r.promptIndex,
    provider: r.provider,
    model: r.model,
    answeredModel: r.answeredModel,
    responseId: r.responseId,
    stopReason: r.stopReason,
    uncachedInputTokens: r.tokensUncachedInput,
    cachedInputTokens: r.tokensCachedInput,
    outputTokens: r.tokensOutput,
    toolCalls: Array.isArray(r.toolCalls)
      ? r.toolCalls.filter((name): name is string => typeof name === 'string')
      : [],
    retries: r.retries,
    // NULL stays null: no recorded start, never an epoch (CR-15).
    startedAt: r.startedAt === null ? null : r.startedAt.toISOString(),
    firstTokenAt: r.firstTokenAt === null ? null : r.firstTokenAt.toISOString(),
    endedAt: r.endedAt === null ? null : r.endedAt.toISOString(),
    error: r.error,
    // NULL stays null — not priced — and never reads as free.
    costUsd: r.costUsd === null ? null : r.costUsd.toNumber(),
    costSource: r.costSource as RequestCostSource | null,
  };
}
