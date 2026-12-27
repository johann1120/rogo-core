// Map-backed SessionTracker. Each startSession writes a row with status
// 'active' and no endedAt; endSession patches the row in place.

import type {
  ContinuationSessionSpend,
  InterruptedSpend,
  ISessionTracker,
} from '../../../../agent-execution/core/ports/SessionTracker.port.js';
import type {
  EndSessionParams,
  StartSessionParams,
} from '../../../../change-requests/core/domain/inputs.js';

import { fakeUuid, type InMemoryStore } from './store.js';

export class FakeSessionTracker implements ISessionTracker {
  constructor(private readonly store: InMemoryStore) {}

  async startSession(params: StartSessionParams): Promise<{ id: string }> {
    const id = fakeUuid();
    this.store.agentSessions.set(id, {
      id,
      ...(params.owner === undefined
        ? { activityRecordId: params.activityRecordId }
        : { activityRecordId: null, owner: params.owner }),
      agentId: params.agentId,
      authMode: params.authMode ?? null,
      subscriptionId: params.subscriptionId ?? null,
      status: 'active',
      tokensInput: 0,
      tokensOutput: 0,
      tokensCachedInput: null,
      // Nothing has run yet, so nothing has been priced.
      apiCostUsd: null,
      model: null,
      errorMessage: null,
      metadata: params.purpose === undefined ? {} : { purpose: params.purpose },
      startedAt: params.startedAt ?? new Date(),
      endedAt: null,
    });
    return { id };
  }

  async stampSubscription(id: string, subscriptionId: string | null): Promise<boolean> {
    const row = this.store.agentSessions.get(id);
    if (row?.status !== 'active') return false;
    this.store.agentSessions.set(id, { ...row, subscriptionId });
    return true;
  }

  async repairContinuationSession(
    agentSessionId: string,
    activityRecordId: string,
    spend: ContinuationSessionSpend,
  ): Promise<boolean> {
    const row = this.store.agentSessions.get(agentSessionId);
    if (row?.activityRecordId !== activityRecordId || row.status !== 'active') return false;
    this.store.agentSessions.set(agentSessionId, {
      ...row,
      status: 'failed',
      tokensInput: spend.usage?.inputTokens ?? 0,
      tokensOutput: spend.usage?.outputTokens ?? 0,
      tokensCachedInput: spend.usage?.cachedInputTokens ?? null,
      apiCostUsd: null,
      errorMessage:
        'Interrupted between durable continuation segments; unrecorded interval is unknown',
      metadata: {
        continuationRecovery: {
          complete: false,
          knownCostUsd: spend.knownCostUsd,
          segments: structuredClone(spend.segments),
        },
      },
      endedAt: new Date(),
    });
    return true;
  }

  async fileInterruptedSpend(activityRecordId: string, spend: InterruptedSpend): Promise<number> {
    let closed = 0;
    for (const [id, row] of this.store.agentSessions) {
      if (row.activityRecordId !== activityRecordId || row.status !== 'active') continue;
      this.store.agentSessions.set(id, {
        ...row,
        status: 'failed',
        tokensInput: spend.usage.inputTokens,
        tokensOutput: spend.usage.outputTokens,
        tokensCachedInput: spend.usage.cachedInputTokens ?? null,
        errorMessage: spend.errorMessage,
        endedAt: new Date(),
      });
      closed += 1;
    }
    return closed;
  }

  async endSession(id: string, result: EndSessionParams): Promise<void> {
    const row = this.store.agentSessions.get(id);
    if (!row) throw new Error(`AgentSession ${id} not found`);
    this.store.agentSessions.set(id, {
      ...row,
      status: result.status,
      tokensInput: result.tokenUsage?.inputTokens ?? 0,
      tokensOutput: result.tokenUsage?.outputTokens ?? 0,
      tokensCachedInput: result.tokenUsage?.cachedInputTokens ?? null,
      apiCostUsd: result.estimatedCost ?? null,
      model: result.model,
      ...(result.answeredModel !== undefined && { answeredModel: result.answeredModel }),
      // As the Prisma tracker files them: absent and null are both NULL.
      provider: result.provider ?? null,
      modelEntryId: result.modelEntryId ?? null,
      presetVersion: result.presetVersion ?? null,
      harness: result.harness ?? null,
      stopReason: result.stopReason == null ? null : result.stopReason.slice(0, 64),
      numTurns: result.numTurns ?? null,
      errorMessage: result.errorMessage,
      metadata: {
        transcript: result.transcript ?? [],
        ...(result.subscription !== undefined && { subscription: result.subscription }),
        ...(result.purpose !== undefined && { purpose: result.purpose }),
        ...(result.effort != null && { effort: result.effort }),
      },
      endedAt: new Date(),
    });
  }
}
